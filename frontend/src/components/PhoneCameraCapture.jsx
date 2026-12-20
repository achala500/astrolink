import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Crosshair,
  FolderUp,
  Layers,
  Play,
  RefreshCw,
  Sliders,
  Square,
  X,
  ZoomIn,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

export default function PhoneCameraCapture({
  isCrimson,
  pairCode,
  activeTargetName,
  onBack,
  onCaptureFile,
}) {
  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [cameraError, setCameraError] = useState(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [caps, setCaps] = useState({});
  const [settings, setSettings] = useState({});
  const [frameCount, setFrameCount] = useState(10);
  const [delaySeconds, setDelaySeconds] = useState(2);
  const [antiShake, setAntiShake] = useState(true);
  const [frameType, setFrameType] = useState('light'); // 'light' | 'dark' | 'flat' | 'bias'
  const [loupeOn, setLoupeOn] = useState(false);
  const [isShooting, setIsShooting] = useState(false);
  const [shotCount, setShotCount] = useState(0);
  const [countdown, setCountdown] = useState(0);
  const [lastStatus, setLastStatus] = useState(null);
  const failedImportFilesRef = useRef([]);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const trackRef = useRef(null);
  const stopShootRef = useRef(false);
  const nativeInputRef = useRef(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      trackRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const startCameraStream = useCallback(async (devId = '') => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Browser Camera API unavailable in this environment. Use Native ProRAW / Photo Import below.');
      return;
    }

    stopCameraStream();
    setCameraError(null);

    try {
      const videoConstraint = devId
        ? { deviceId: { exact: devId }, width: { ideal: 3840 }, height: { ideal: 2160 } }
        : { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } };

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: false,
      });

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      trackRef.current = track;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      if (track) {
        const trackCaps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
        const trackSettings = typeof track.getSettings === 'function' ? track.getSettings() : {};
        setCaps(trackCaps || {});
        setSettings(trackSettings || {});
      }

      if (navigator.mediaDevices.enumerateDevices) {
        const allDevs = await navigator.mediaDevices.enumerateDevices();
        const cams = allDevs.filter((d) => d.kind === 'videoinput');
        setDevices(cams);
        if (!devId && cams.length && track) {
          const curId = track.getSettings?.().deviceId;
          if (curId) setSelectedDeviceId(curId);
        }
      }
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err?.name === 'NotAllowedError'
          ? 'Camera permission denied. Allow camera access or use Native ProRAW / Photo Import.'
          : 'No hardware camera accessible in this browser session. Connect via mobile browser or use Native Photo Import.'
      );
      setCameraActive(false);
    }
  }, [stopCameraStream]);

  useEffect(() => {
    const timer = setTimeout(() => {
      startCameraStream();
    }, 60);
    return () => {
      clearTimeout(timer);
      stopShootRef.current = true;
      stopCameraStream();
    };
  }, [startCameraStream, stopCameraStream]);

  const applyTrackConstraint = async (key, val, modeKey = null, modeVal = 'manual') => {
    const track = trackRef.current;
    if (!track || typeof track.applyConstraints !== 'function') return;
    try {
      const advanced = {};
      if (modeKey) advanced[modeKey] = modeVal;
      advanced[key] = val;
      await track.applyConstraints({ advanced: [advanced] });
      setSettings((prev) => ({ ...prev, [key]: val }));
    } catch {
      // Hardware sensor ignored constraint
    }
  };

  const captureSingleFrame = useCallback(async () => {
    const vid = videoRef.current;
    if (!vid || !vid.videoWidth || !vid.videoHeight) return false;
    const canvas = document.createElement('canvas');
    canvas.width = vid.videoWidth;
    canvas.height = vid.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.96));
    if (!blob) return false;
    const filename = `phone_${frameType}_${Date.now()}.jpg`;
    const file = new File([blob], filename, { type: 'image/jpeg' });

    const expSec = settings.exposureTime ? Math.max(0.1, Number(settings.exposureTime) / 1e6) : 1.0;
    try {
      const result = await onCaptureFile(file, frameType, expSec, pairCode);
      const ok = typeof result === 'object' ? Boolean(result?.ok) : Boolean(result);
      if (!ok) {
        const reason =
          (typeof result === 'object' && (result?.reason || result?.error)) ||
          `Upload rejected for ${filename}`;
        setLastStatus({ type: 'error', text: reason, retryable: false });
        soundEngine.playWarning();
        return false;
      }
      setShotCount((c) => c + 1);
      setLastStatus({ type: 'success', text: `Captured ${filename} -> Live Stack`, retryable: false });
      soundEngine.playFrameCaptured();
      return true;
    } catch (err) {
      setLastStatus({
        type: 'error',
        text: err?.message || `Failed to upload ${filename}`,
        retryable: false,
      });
      soundEngine.playWarning();
      return false;
    }
  }, [frameType, onCaptureFile, pairCode, settings.exposureTime]);

  const startCaptureSequence = async () => {
    soundEngine.playClick();
    if (!cameraActive) return;
    stopShootRef.current = false;
    setIsShooting(true);
    setShotCount(0);

    if (antiShake) {
      for (let s = 3; s >= 1; s--) {
        if (stopShootRef.current) break;
        setCountdown(s);
        await new Promise((r) => setTimeout(r, 1000));
      }
      setCountdown(0);
    }

    for (let i = 0; i < frameCount; i++) {
      if (stopShootRef.current) break;
      await captureSingleFrame();
      if (i < frameCount - 1 && !stopShootRef.current) {
        await new Promise((r) => setTimeout(r, Math.max(250, delaySeconds * 1000)));
      }
    }

    setIsShooting(false);
    setCountdown(0);
  };

  const handleNativeImport = async (files) => {
    if (!files || !files.length) return;
    soundEngine.playClick();
    const list = Array.from(files);
    let imported = 0;
    const failedFiles = [];
    let lastError = null;

    for (const file of list) {
      try {
        const result = await onCaptureFile(file, frameType, 15.0, pairCode);
        const ok = typeof result === 'object' ? Boolean(result?.ok) : Boolean(result);
        if (ok) {
          imported += 1;
          setShotCount((c) => c + 1);
        } else {
          failedFiles.push(file);
          lastError =
            (typeof result === 'object' && (result?.reason || result?.error)) ||
            `Upload rejected for ${file.name}`;
        }
      } catch (err) {
        failedFiles.push(file);
        lastError = err?.message || `Failed to import ${file.name}`;
      }
    }

    failedImportFilesRef.current = failedFiles;
    if (nativeInputRef.current) {
      nativeInputRef.current.value = '';
    }

    if (imported === 0) {
      soundEngine.playWarning();
      setLastStatus({
        type: 'error',
        text: lastError || `Failed to import ${list.length} file(s)`,
        retryable: failedFiles.length > 0,
      });
    } else if (failedFiles.length > 0) {
      soundEngine.playWarning();
      setLastStatus({
        type: 'warning',
        text: `Imported ${imported}/${list.length} (${failedFiles.length} failed${lastError ? `: ${lastError}` : ''})`,
        retryable: true,
      });
    } else {
      soundEngine.playFrameCaptured();
      setLastStatus({
        type: 'success',
        text: imported === 1 ? `Imported ${list[0].name} -> Live Stack` : `Imported ${imported} file(s) -> Live Stack`,
        retryable: false,
      });
    }
  };

  const hasExposureCap = Boolean(caps.exposureTime?.min !== undefined && caps.exposureTime?.max !== undefined);
  const hasIsoCap = Boolean(caps.iso?.min !== undefined && caps.iso?.max !== undefined);
  const hasFocusCap = Boolean(caps.focusDistance?.min !== undefined && caps.focusDistance?.max !== undefined);
  const hasZoomCap = Boolean(caps.zoom?.min !== undefined && caps.zoom?.max !== undefined);

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-black ${
        isCrimson ? 'theme-crimson text-red-400' : 'text-[#F4F3EF]'
      }`}
    >
      {/* Hidden Native Camera / ProRAW DNG Input */}
      <input
        ref={nativeInputRef}
        type="file"
        accept="image/*,.dng,.raw,.cr2,.cr3,.nef,.arw,.tif,.tiff,.fits"
        capture="environment"
        multiple
        onChange={(e) => handleNativeImport(e.target.files)}
        className="hidden"
      />

      {/* Top Camera Telemetry Header */}
      <header className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2 bg-black/90 z-10">
        <div className="flex items-center gap-2.5">
          <button
            id="camera-back-btn"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              stopShootRef.current = true;
              onBack();
            }}
            className="h-9 px-3 rounded-full instrument-panel flex items-center gap-1.5 text-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Studio</span>
          </button>

          <div>
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Camera className="w-4 h-4 text-[#E5A93C]" />
              <span>Phone Camera Capture</span>
              {pairCode && (
                <span className="px-2 py-0.5 rounded bg-[#38B2AC]/20 text-[#38B2AC] font-instrument text-[10px]">
                  PAIRED {pairCode}
                </span>
              )}
            </div>
            <p className="font-instrument text-[10px] opacity-55">
              {activeTargetName ? `Target: ${activeTargetName} · ` : ''}
              {shotCount > 0 ? `${shotCount} frames streamed` : 'Ready on Tripod / Mount'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {devices.length > 1 && (
            <select
              aria-label="Select Phone Lens"
              value={selectedDeviceId}
              onChange={(e) => {
                setSelectedDeviceId(e.target.value);
                startCameraStream(e.target.value);
              }}
              className="h-9 px-2.5 rounded-full bg-white/[0.05] border border-white/15 text-[11px] max-w-[140px]"
            >
              {devices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId} className="bg-black">
                  {d.label || `Lens ${i + 1}`}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setLoupeOn((v) => !v)}
            className={`h-9 px-3 rounded-full border text-[11px] flex items-center gap-1.5 ${
              loupeOn ? 'bg-[#E5A93C] text-black border-[#E5A93C] font-semibold' : 'instrument-panel'
            }`}
            title="Toggle 4x Focus Zoom Loupe"
          >
            <ZoomIn className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Focus Loupe</span>
          </button>

          <button
            type="button"
            onClick={() => startCameraStream(selectedDeviceId)}
            className="h-9 w-9 rounded-full instrument-panel flex items-center justify-center"
            title="Re-initialize Camera"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Main Viewfinder */}
      <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-contain transition-transform duration-300 ${
            loupeOn ? 'scale-[3.0]' : 'scale-100'
          } ${cameraActive ? 'opacity-100' : 'opacity-20'}`}
        />

        {/* Optical Center Focus Crosshair */}
        {cameraActive && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Crosshair className={`w-12 h-12 opacity-45 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
          </div>
        )}

        {/* Anti-Shake Countdown Overlay */}
        {countdown > 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/55 backdrop-blur-sm">
            <span className="font-instrument text-6xl font-bold text-[#E5A93C]">{countdown}</span>
            <span className="label-micro mt-2 opacity-75">MOUNT VIBRATION SETTLE TIMER</span>
          </div>
        )}

        {/* Honest Error / Fallback Import Overlay when Camera Hardware Blocked or Absent */}
        {!cameraActive && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-md w-full instrument-panel rounded-2xl p-6 text-center space-y-4">
              <Camera className="w-10 h-10 mx-auto text-[#E5A93C]" />
              <h3 className="font-serif-display text-2xl">Direct Lens or ProRAW Capture</h3>
              <p className="text-xs opacity-70 leading-relaxed">
                {cameraError ||
                  'Waiting for rear camera feed... For 15–30s Night Mode or Apple ProRAW/DNG exposures, tap below to shoot or pick photos from your phone.'}
              </p>
              <button
                id="camera-native-import-btn"
                type="button"
                onClick={() => nativeInputRef.current?.click()}
                className="w-full h-11 rounded-full bg-[#E5A93C] text-black font-semibold text-xs uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-[#efc064]"
              >
                <FolderUp className="w-4 h-4" />
                <span>Shoot / Import Native Photos & DNG</span>
              </button>
            </div>
          </div>
        )}

        {lastStatus && (
          <div
            id="phone-camera-status"
            data-status-type={lastStatus.type}
            role={lastStatus.type === 'error' ? 'alert' : 'status'}
            className={`absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full border text-[11px] font-instrument flex items-center gap-2 max-w-[92vw] shadow-xl backdrop-blur-md ${
              lastStatus.type === 'error'
                ? isCrimson
                  ? 'bg-[#120202]/95 border-red-600/70 text-red-300'
                  : 'bg-[#190c0c]/95 border-[#D93829]/60 text-[#fca5a5]'
                : lastStatus.type === 'warning'
                  ? isCrimson
                    ? 'bg-[#120202]/95 border-red-700/60 text-red-300'
                    : 'bg-[#19150b]/95 border-[#E5A93C]/50 text-[#f6d38b]'
                  : isCrimson
                    ? 'bg-black/95 border-red-800/60 text-red-400'
                    : 'instrument-panel text-[#38B2AC]'
            }`}
          >
            {lastStatus.type === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">{lastStatus.text}</span>
            {lastStatus.retryable && (
              <button
                type="button"
                onClick={() => handleNativeImport(failedImportFilesRef.current)}
                className="px-2 py-0.5 rounded-full border border-white/20 hover:bg-white/10 text-[10px] shrink-0"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss status"
              onClick={() => setLastStatus(null)}
              className="opacity-65 hover:opacity-100 shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {/* Bottom Controls: Real Supported Sensor Sliders + Intervalometer */}
      <div className="border-t border-white/[0.08] bg-black/95 p-4 space-y-3 z-10">
        {/* Real Camera Hardware Sliders (only rendered for capabilities reported by OS/Browser) */}
        {(hasExposureCap || hasIsoCap || hasFocusCap || hasZoomCap) ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-2 border-b border-white/[0.06]">
            {hasExposureCap && (
              <div>
                <div className="flex justify-between font-instrument text-[10px] opacity-70 mb-1">
                  <span>SHUTTER</span>
                  <span>{Math.round(Number(settings.exposureTime || caps.exposureTime.min) / 1000)}ms</span>
                </div>
                <input
                  type="range"
                  min={caps.exposureTime.min}
                  max={caps.exposureTime.max}
                  step={Math.max(100, Math.round((caps.exposureTime.max - caps.exposureTime.min) / 50))}
                  value={settings.exposureTime || caps.exposureTime.min}
                  onChange={(e) => applyTrackConstraint('exposureTime', Number(e.target.value), 'exposureMode', 'manual')}
                  className="precision-slider"
                />
              </div>
            )}
            {hasIsoCap && (
              <div>
                <div className="flex justify-between font-instrument text-[10px] opacity-70 mb-1">
                  <span>ISO GAIN</span>
                  <span>{Math.round(settings.iso || caps.iso.min)}</span>
                </div>
                <input
                  type="range"
                  min={caps.iso.min}
                  max={caps.iso.max}
                  step={caps.iso.step || 50}
                  value={settings.iso || caps.iso.min}
                  onChange={(e) => applyTrackConstraint('iso', Number(e.target.value))}
                  className="precision-slider"
                />
              </div>
            )}
            {hasFocusCap && (
              <div>
                <div className="flex justify-between font-instrument text-[10px] opacity-70 mb-1">
                  <span>INFINITY FOCUS</span>
                  <span>{Number(settings.focusDistance || caps.focusDistance.max).toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={caps.focusDistance.min}
                  max={caps.focusDistance.max}
                  step={caps.focusDistance.step || 0.02}
                  value={settings.focusDistance || caps.focusDistance.max}
                  onChange={(e) => applyTrackConstraint('focusDistance', Number(e.target.value), 'focusMode', 'manual')}
                  className="precision-slider"
                />
              </div>
            )}
            {hasZoomCap && (
              <div>
                <div className="flex justify-between font-instrument text-[10px] opacity-70 mb-1">
                  <span>OPTICAL ZOOM</span>
                  <span>{Number(settings.zoom || 1).toFixed(1)}x</span>
                </div>
                <input
                  type="range"
                  min={caps.zoom.min}
                  max={caps.zoom.max}
                  step={caps.zoom.step || 0.1}
                  value={settings.zoom || 1}
                  onChange={(e) => applyTrackConstraint('zoom', Number(e.target.value))}
                  className="precision-slider"
                />
              </div>
            )}
          </div>
        ) : cameraActive ? (
          <div className="flex items-center justify-between text-[11px] opacity-65 px-1">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-[#E5A93C]" />
              <span>Browser auto-exposure active. For 30s Night/ProRAW DNG, use Native Import.</span>
            </span>
            <button
              type="button"
              onClick={() => nativeInputRef.current?.click()}
              className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[#F4F3EF] font-instrument text-[10px]"
            >
              IMPORT DNG/RAW
            </button>
          </div>
        ) : null}

        {/* Sequence Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {/* Frame Type */}
            <div className="flex rounded-lg border border-white/10 overflow-hidden font-instrument text-[10px]">
              {['light', 'dark', 'flat', 'bias'].map((ft) => (
                <button
                  key={ft}
                  type="button"
                  onClick={() => setFrameType(ft)}
                  className={`px-2.5 py-1.5 uppercase ${
                    frameType === ft ? 'bg-[#38B2AC] text-black font-semibold' : 'bg-white/[0.03] opacity-65'
                  }`}
                >
                  {ft}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 font-instrument text-[10px] px-2 py-1 rounded-lg border border-white/10">
              <Layers className="w-3 h-3 opacity-60" />
              {[1, 5, 10, 20, 50].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setFrameCount(n)}
                  className={`px-1.5 py-0.5 rounded ${frameCount === n ? 'bg-[#E5A93C] text-black font-bold' : 'opacity-65'}`}
                >
                  {n}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setDelaySeconds((d) => (d === 2 ? 5 : d === 5 ? 1 : 2))}
              className="px-2.5 py-1.5 rounded-lg border border-white/10 font-instrument text-[10px]"
            >
              DELAY {delaySeconds}S
            </button>

            <button
              type="button"
              onClick={() => setAntiShake((a) => !a)}
              className={`px-2.5 py-1.5 rounded-lg border font-instrument text-[10px] ${
                antiShake ? 'border-[#E5A93C]/50 text-[#E5A93C]' : 'border-white/10 opacity-55'
              }`}
            >
              3S SETTLE
            </button>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={() => nativeInputRef.current?.click()}
              className="h-10 px-4 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium flex items-center gap-1.5"
            >
              <FolderUp className="w-3.5 h-3.5" />
              <span>ProRAW / Files</span>
            </button>

            {cameraActive &&
              (isShooting ? (
                <button
                  type="button"
                  onClick={() => {
                    stopShootRef.current = true;
                    setIsShooting(false);
                  }}
                  className="h-10 px-5 rounded-full bg-[#D93829] text-white font-semibold text-xs uppercase tracking-wider flex items-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Stop ({shotCount}/{frameCount})</span>
                </button>
              ) : (
                <button
                  id="camera-start-capture"
                  type="button"
                  onClick={startCaptureSequence}
                  className="h-10 px-5 rounded-full bg-[#E5A93C] text-black font-semibold text-xs uppercase tracking-wider flex items-center gap-1.5 hover:bg-[#efc064]"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Shoot {frameCount} {frameType.toUpperCase()}s</span>
                </button>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}
