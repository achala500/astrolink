import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Crosshair,
  Flame,
  FolderUp,
  Layers,
  Moon,
  Play,
  RefreshCw,
  Sliders,
  Square,
  ZoomIn,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

export default function PhoneCameraCapture({
  isCrimson,
  onToggleCrimson,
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
    await onCaptureFile(file, frameType, expSec, pairCode);
    setShotCount((c) => c + 1);
    setLastStatus(`Captured ${filename} -> Live Stack`);
    soundEngine.playFrameCaptured();
    return true;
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
    for (const file of Array.from(files)) {
      await onCaptureFile(file, frameType, 15.0, pairCode);
      setShotCount((c) => c + 1);
      setLastStatus(`Imported ${file.name} -> Live Stack`);
    }
  };

  const hasExposureCap = Boolean(caps.exposureTime?.min !== undefined && caps.exposureTime?.max !== undefined);
  const hasIsoCap = Boolean(caps.iso?.min !== undefined && caps.iso?.max !== undefined);
  const hasFocusCap = Boolean(caps.focusDistance?.min !== undefined && caps.focusDistance?.max !== undefined);
  const hasZoomCap = Boolean(caps.zoom?.min !== undefined && caps.zoom?.max !== undefined);

  return (
    <div
      className={`fixed inset-0 z-40 flex flex-col bg-black ${
        isCrimson ? 'theme-crimson text-red-400' : 'text-ink'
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
      <header className="px-4 py-3 border-b border-line/[0.08] flex items-center justify-between gap-2 bg-black/90 z-10">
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
              <Camera className="w-4 h-4 text-accent" />
              <span>Phone Camera Capture</span>
              {pairCode && (
                <span className="px-2 py-0.5 rounded bg-secondary/20 text-secondary font-instrument text-[10px]">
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
              className="h-9 px-2.5 rounded-full bg-surface/[0.05] border border-line/15 text-[11px] max-w-[140px]"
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
              loupeOn ? 'bg-accent text-black border-accent font-semibold' : 'instrument-panel'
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

          {onToggleCrimson && (
            <button
              id="camera-toggle-crimson"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onToggleCrimson();
              }}
              className={`h-9 w-9 rounded-full border flex items-center justify-center transition-all active:scale-95 ${
                isCrimson
                  ? 'bg-red-600 text-black border-red-500'
                  : 'instrument-panel hover:border-line/25 text-ink-secondary hover:text-ink'
              }`}
              aria-label="Toggle 656nm Crimson Night Vision"
              title="Toggle 656nm Crimson Night Vision"
            >
              {isCrimson ? <Flame className="w-3.5 h-3.5 fill-current" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          )}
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
            <Crosshair className={`w-12 h-12 opacity-45 ${isCrimson ? 'text-red-500' : 'text-accent'}`} />
          </div>
        )}

        {/* Anti-Shake Countdown Overlay */}
        {countdown > 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/55 backdrop-blur-sm">
            <span className="font-instrument text-6xl font-bold text-accent">{countdown}</span>
            <span className="label-micro mt-2 opacity-75">MOUNT VIBRATION SETTLE TIMER</span>
          </div>
        )}

        {/* Honest Error / Fallback Import Overlay when Camera Hardware Blocked or Absent */}
        {!cameraActive && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-md w-full instrument-panel rounded-2xl p-6 text-center space-y-4">
              <Camera className="w-10 h-10 mx-auto text-accent" />
              <h3 className="font-serif-display text-2xl">Direct Lens or ProRAW Capture</h3>
              <p className="text-xs opacity-70 leading-relaxed">
                {cameraError ||
                  'Waiting for rear camera feed... For 15–30s Night Mode or Apple ProRAW/DNG exposures, tap below to shoot or pick photos from your phone.'}
              </p>
              <button
                id="camera-native-import-btn"
                type="button"
                onClick={() => nativeInputRef.current?.click()}
                className="w-full h-11 rounded-full bg-accent text-black font-semibold text-xs uppercase tracking-wider flex items-center justify-center gap-2 hover:bg-accent-hover"
              >
                <FolderUp className="w-4 h-4" />
                <span>Shoot / Import Native Photos & DNG</span>
              </button>
            </div>
          </div>
        )}

        {lastStatus && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full instrument-panel text-[11px] font-instrument flex items-center gap-1.5 text-secondary">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{lastStatus}</span>
          </div>
        )}
      </div>

      {/* Bottom Controls: Real Supported Sensor Sliders + Intervalometer */}
      <div className="border-t border-line/[0.08] bg-black/95 p-4 space-y-3 z-10">
        {/* Real Camera Hardware Sliders (only rendered for capabilities reported by OS/Browser) */}
        {(hasExposureCap || hasIsoCap || hasFocusCap || hasZoomCap) ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-2 border-b border-line/[0.06]">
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
              <Sliders className="w-3.5 h-3.5 text-accent" />
              <span>Browser auto-exposure active. For 30s Night/ProRAW DNG, use Native Import.</span>
            </span>
            <button
              type="button"
              onClick={() => nativeInputRef.current?.click()}
              className="px-2.5 py-1 rounded-lg bg-surface/10 hover:bg-surface/20 text-ink font-instrument text-[10px]"
            >
              IMPORT DNG/RAW
            </button>
          </div>
        ) : null}

        {/* Sequence Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {/* Frame Type */}
            <div className="flex rounded-lg border border-line/10 overflow-hidden font-instrument text-[10px]">
              {['light', 'dark', 'flat', 'bias'].map((ft) => (
                <button
                  key={ft}
                  type="button"
                  onClick={() => setFrameType(ft)}
                  className={`px-2.5 py-1.5 uppercase ${
                    frameType === ft ? 'bg-secondary text-black font-semibold' : 'bg-surface/[0.03] opacity-65'
                  }`}
                >
                  {ft}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 font-instrument text-[10px] px-2 py-1 rounded-lg border border-line/10">
              <Layers className="w-3 h-3 opacity-60" />
              {[1, 5, 10, 20, 50].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setFrameCount(n)}
                  className={`px-1.5 py-0.5 rounded ${frameCount === n ? 'bg-accent text-black font-bold' : 'opacity-65'}`}
                >
                  {n}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setDelaySeconds((d) => (d === 2 ? 5 : d === 5 ? 1 : 2))}
              className="px-2.5 py-1.5 rounded-lg border border-line/10 font-instrument text-[10px]"
            >
              DELAY {delaySeconds}S
            </button>

            <button
              type="button"
              onClick={() => setAntiShake((a) => !a)}
              className={`px-2.5 py-1.5 rounded-lg border font-instrument text-[10px] ${
                antiShake ? 'border-accent/50 text-accent' : 'border-line/10 opacity-55'
              }`}
            >
              3S SETTLE
            </button>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={() => nativeInputRef.current?.click()}
              className="h-10 px-4 rounded-full border border-line/15 bg-surface/[0.04] hover:bg-surface/[0.09] text-xs font-medium flex items-center gap-1.5"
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
                  className="h-10 px-5 rounded-full bg-danger text-danger-ink font-semibold text-xs uppercase tracking-wider flex items-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Stop ({shotCount}/{frameCount})</span>
                </button>
              ) : (
                <button
                  id="camera-start-capture"
                  type="button"
                  onClick={startCaptureSequence}
                  className="h-10 px-5 rounded-full bg-accent text-black font-semibold text-xs uppercase tracking-wider flex items-center gap-1.5 hover:bg-accent-hover"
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
