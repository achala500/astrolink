import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Camera,
  X,
  Usb,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  HardDrive,
  Smartphone,
  QrCode,
  FolderOpen,
  Cloud,
  Radio,
  Copy,
  Download,
  Trash2,
} from 'lucide-react';
import { generateQrMatrix } from '../utils/qrcode';
import { soundEngine } from '../utils/audio';

export default function CameraModal({
  isOpen,
  onClose,
  isCrimson,
  backendUrl,
  isStandalone,
  connectionState,
  onUseBrowserEngine,
  calibration,
  pairingStatus,
  mountStatus,
  folderWatchActive,
  folderWatchName,
  onOpenPhoneCamera,
  onToggleFolderWatch,
  onUploadCalibration,
  onClearCalibration,
  onSaveBackendUrl,
  onMountConnected,
}) {
  const [detectedCameras, setDetectedCameras] = useState([]);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState(null);
  const [activeTab, setActiveTab] = useState('phone'); // 'phone' | 'usb' | 'folder' | 'mount' | 'cloud'

  // QR Pairing state
  const [pairCode, setPairCode] = useState(pairingStatus?.activeCode || null);
  const [pairError, setPairError] = useState(null);
  const [generatingPair, setGeneratingPair] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Calibration action state
  const [calError, setCalError] = useState(null);
  const [calBusy, setCalBusy] = useState(false);
  const [lastCalAction, setLastCalAction] = useState(null);

  // Alpaca / INDI Network Mount state
  const [netProtocol, setNetProtocol] = useState('alpaca');
  const [netHost, setNetHost] = useState('127.0.0.1');
  const [netPort, setNetPort] = useState('11111');
  const [probeResult, setProbeResult] = useState(null);
  const [probingNet, setProbingNet] = useState(false);
  const [mountError, setMountError] = useState(null);
  const [connectingMountDev, setConnectingMountDev] = useState(null);
  const [lastMountDev, setLastMountDev] = useState(null);

  // Custom Cloud Server URL state
  const [cloudInput, setCloudInput] = useState(() => localStorage.getItem('astrolink_backend_url') || backendUrl || '');
  const [cloudTestResult, setCloudTestResult] = useState(null);
  const [testingCloud, setTestingCloud] = useState(false);

  const effectiveState = connectionState || (isStandalone ? 'standalone' : 'offline');
  const isOnline = effectiveState === 'online';
  const isReconnecting = effectiveState === 'reconnecting';

  const scanCameras = useCallback(async () => {
    if (isStandalone) {
      setDetectedCameras([]);
      setScanError(null);
      return;
    }
    setIsScanning(true);
    setScanError(null);
    soundEngine.playClick();
    try {
      const res = await fetch(`${backendUrl || ''}/api/camera/detect`);
      const data = await res.json().catch(() => null);
      if (res.ok) {
        setDetectedCameras(data?.cameras || []);
      } else {
        setScanError(data?.detail || data?.reason || `Camera scan failed (HTTP ${res.status})`);
      }
    } catch (err) {
      setScanError(err?.message || 'Station unreachable while scanning USB cameras.');
    } finally {
      setIsScanning(false);
    }
  }, [backendUrl, isStandalone]);

  useEffect(() => {
    if (!isOpen || isStandalone) return undefined;
    let cancelled = false;
    fetch(`${backendUrl || ''}/api/camera/detect`)
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (res.ok) {
          setDetectedCameras(data?.cameras || []);
          setScanError(null);
        } else {
          setScanError(data?.detail || data?.reason || `Camera scan failed (HTTP ${res.status})`);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setScanError(err?.message || 'Station offline — unable to scan USB cameras.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, backendUrl, isStandalone]);

  const effectivePairCode = pairCode || pairingStatus?.activeCode || 'MOBILE';

  const pairUrl = useMemo(() => {
    const base = `${window.location.origin}${window.location.pathname}`;
    const url = new URL(base);
    url.searchParams.set('mode', 'phone-camera');
    url.searchParams.set('pair', effectivePairCode);
    if (backendUrl) {
      url.searchParams.set('backend', backendUrl);
    }
    return url.toString();
  }, [effectivePairCode, backendUrl]);

  const qrMatrix = useMemo(() => generateQrMatrix(pairUrl), [pairUrl]);

  const handleGeneratePairCode = async () => {
    soundEngine.playClick();
    setPairError(null);
    if (isStandalone) {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
      setPairCode(code);
      return;
    }
    setGeneratingPair(true);
    try {
      const res = await fetch(`${backendUrl || ''}/api/pair/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.code) {
        setPairCode(data.code);
      } else {
        setPairError(data?.detail || data?.reason || `Failed to generate pair code (HTTP ${res.status})`);
      }
    } catch (err) {
      setPairError(err?.message || 'Station unreachable while generating QR pair code.');
    } finally {
      setGeneratingPair(false);
    }
  };

  const handleProbeNetwork = async () => {
    soundEngine.playClick();
    if (isStandalone) {
      setProbeResult({
        reachable: false,
        error: 'ASCOM Alpaca / INDI LAN probing requires connecting a Python Station Server (same LAN or USB bridge).',
        devices: [],
      });
      return;
    }
    setProbingNet(true);
    try {
      const res = await fetch(`${backendUrl || ''}/api/hardware/probe-network`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          host: netHost,
          port: Number(netPort) || (netProtocol === 'alpaca' ? 11111 : 7624),
          protocol: netProtocol,
        }),
      });
      if (res.ok) {
        setProbeResult(await res.json());
      } else {
        setProbeResult({ reachable: false, error: `HTTP ${res.status}`, devices: [] });
      }
    } catch (err) {
      setProbeResult({ reachable: false, error: err?.message || 'Probe failed', devices: [] });
    } finally {
      setProbingNet(false);
    }
  };

  const handleConnectMount = async (deviceNumber) => {
    soundEngine.playClick();
    setMountError(null);
    setLastMountDev(deviceNumber);
    setConnectingMountDev(deviceNumber);
    try {
      const res = await fetch(`${backendUrl || ''}/api/hardware/mount/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          host: netHost,
          port: Number(netPort) || 11111,
          deviceNumber,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) {
        if (onMountConnected) onMountConnected(data);
        setProbeResult((p) => ({ ...(p || {}), mountConnected: true }));
      } else {
        setMountError(data?.detail || data?.reason || `Mount connection failed (HTTP ${res.status})`);
      }
    } catch (err) {
      setMountError(err?.message || 'Station unreachable while connecting telescope mount.');
    } finally {
      setConnectingMountDev(null);
    }
  };

  const handleCalibrationUpload = async (frameType, fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length || !onUploadCalibration) return;
    setCalError(null);
    setCalBusy(true);
    setLastCalAction({ kind: 'upload', frameType, files });
    try {
      const res = await onUploadCalibration(frameType, files);
      if (res && res.ok === false) {
        setCalError(res.error || `Failed to upload ${frameType} calibration frame(s).`);
      }
    } catch (err) {
      setCalError(err?.message || `Failed to upload ${frameType} calibration frame(s).`);
    } finally {
      setCalBusy(false);
    }
  };

  const handleCalibrationClear = async (frameType = 'all') => {
    if (!onClearCalibration) return;
    setCalError(null);
    setCalBusy(true);
    setLastCalAction({ kind: 'clear', frameType });
    try {
      const res = await onClearCalibration(frameType);
      if (res && res.ok === false) {
        setCalError(res.error || 'Failed to clear calibration frames.');
      }
    } catch (err) {
      setCalError(err?.message || 'Failed to clear calibration frames.');
    } finally {
      setCalBusy(false);
    }
  };

  const handleRetryCalibration = () => {
    if (!lastCalAction) return;
    if (lastCalAction.kind === 'upload') {
      handleCalibrationUpload(lastCalAction.frameType, lastCalAction.files);
    } else if (lastCalAction.kind === 'clear') {
      handleCalibrationClear(lastCalAction.frameType);
    }
  };

  const handleTestCloud = async () => {
    soundEngine.playClick();
    const cleaned = cloudInput.trim().replace(/\/+$/, '');
    if (!cleaned) {
      onSaveBackendUrl('');
      if (onUseBrowserEngine) onUseBrowserEngine();
      setCloudTestResult({ ok: true, msg: 'Switched to On-Device Browser Engine (zero server needed).' });
      return;
    }
    setTestingCloud(true);
    setCloudTestResult(null);
    try {
      const res = await fetch(`${cleaned}/api/health`);
      if (res.ok) {
        const info = await res.json();
        onSaveBackendUrl(cleaned);
        setCloudTestResult({
          ok: true,
          msg: `Connected to ${info.neuralProvider || 'AstroLink Server'} (${cleaned})`,
        });
      } else {
        setCloudTestResult({ ok: false, msg: `Server responded HTTP ${res.status}` });
      }
    } catch (err) {
      setCloudTestResult({ ok: false, msg: `Unreachable: ${err?.message || 'Check CORS & URL'}` });
    } finally {
      setTestingCloud(false);
    }
  };

  if (!isOpen) return null;

  const calDark = calibration?.darkCount || 0;
  const calFlat = calibration?.flatCount || 0;
  const calBias = calibration?.biasCount || 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div
        className={`relative w-full max-w-xl rounded-2xl p-6 border shadow-2xl max-h-[90vh] flex flex-col ${
          isCrimson ? 'bg-black border-red-900/60 text-red-400' : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08] flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <Camera className={`w-5 h-5 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Devices, Calibration & Cloud Hub</h2>
              <p
                id="camera-modal-status-header"
                className={`font-instrument text-[10px] ${
                  isOnline || isStandalone ? 'opacity-55' : isCrimson ? 'text-red-400' : 'text-[#E5A93C]'
                }`}
              >
                {isStandalone
                  ? 'On-Device Browser Engine'
                  : isOnline
                    ? `Station Connected · ${backendUrl || window.location.host}`
                    : isReconnecting
                      ? `Reconnecting to Station · ${backendUrl || window.location.host}`
                      : `Station Offline · ${backendUrl || window.location.host}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onClose();
            }}
            className="p-1.5 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 5 Real Connection Tabs */}
        <div className="flex flex-wrap gap-1.5 my-4 p-1 rounded-xl bg-white/[0.03] border border-white/[0.07] flex-shrink-0">
          {[
            { id: 'phone', label: 'Phone & QR', icon: Smartphone },
            { id: 'usb', label: 'USB & Bridge', icon: Usb },
            { id: 'folder', label: 'Folders & Cal', icon: FolderOpen },
            { id: 'mount', label: 'Mount & GoTo', icon: Radio },
            { id: 'cloud', label: 'Cloud Host', icon: Cloud },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                id={`conn-tab-${tab.id}`}
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  setActiveTab(tab.id);
                }}
                className={`flex-1 min-w-[90px] py-1.5 px-2.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1.5 transition-all ${
                  activeTab === tab.id
                    ? isCrimson
                      ? 'bg-red-600 text-black'
                      : 'bg-[#F4F3EF] text-black'
                    : 'opacity-65 hover:opacity-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1: Phone Camera & QR Pairing */}
        {activeTab === 'phone' && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
            <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.08] flex flex-col sm:flex-row items-center gap-4">
              {/* Crisp Offline QR Code SVG */}
              <div className="p-2.5 rounded-xl bg-white flex-shrink-0">
                <svg
                  id="qr-pairing-svg"
                  viewBox={`0 0 ${qrMatrix.length} ${qrMatrix.length}`}
                  className="w-28 h-28 block"
                  shapeRendering="crispEdges"
                >
                  <rect x="0" y="0" width={qrMatrix.length} height={qrMatrix.length} fill="#ffffff" />
                  {qrMatrix.map((row, r) =>
                    row.map((val, c) =>
                      val ? <rect key={`${r}-${c}`} x={c} y={r} width="1" height="1" fill="#000000" /> : null
                    )
                  )}
                </svg>
              </div>

              <div className="space-y-2.5 flex-1">
                <div className="flex items-center justify-between">
                  <span className="label-micro opacity-60">SCAN TO SHOOT FROM PHONE</span>
                  <span className="px-2 py-0.5 rounded bg-[#E5A93C]/20 text-[#E5A93C] font-instrument text-[10px]">
                    CODE {effectivePairCode}
                  </span>
                </div>
                <p className="text-[11px] opacity-75 leading-relaxed">
                  Scan this QR code with any iPhone or Android camera on your tripod to stream live sub-exposures straight into this workspace.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    id="conn-new-pair-code"
                    type="button"
                    disabled={generatingPair}
                    onClick={handleGeneratePairCode}
                    className="px-3 py-1.5 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-[11px] flex items-center gap-1 disabled:opacity-50"
                  >
                    <QrCode className="w-3.5 h-3.5" /> {generatingPair ? 'Generating...' : 'New Code'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(pairUrl);
                      setCopiedUrl(true);
                      setTimeout(() => setCopiedUrl(false), 2000);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-[11px] flex items-center gap-1"
                  >
                    <Copy className="w-3.5 h-3.5" /> {copiedUrl ? 'Copied' : 'Copy Link'}
                  </button>
                  <button
                    id="conn-launch-phone-camera"
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenPhoneCamera();
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-[#E5A93C] text-black font-semibold text-[11px] flex items-center gap-1"
                  >
                    <Camera className="w-3.5 h-3.5" /> Open Phone Camera Here
                  </button>
                </div>
                {pairError && (
                  <div
                    role="alert"
                    className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-[11px] font-instrument ${
                      isCrimson
                        ? 'bg-red-950/30 border-red-700/60 text-red-300'
                        : 'bg-[#D93829]/10 border-[#D93829]/40 text-[#fca5a5]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{pairError}</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleGeneratePairCode}
                      className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </div>
            </div>

            {pairingStatus?.devices?.length > 0 && (
              <div className="space-y-1.5">
                <div className="label-micro opacity-60">CONNECTED MOBILE / BRIDGE NODES</div>
                {pairingStatus.devices.map((d, idx) => (
                  <div key={idx} className="p-2.5 rounded-xl bg-white/[0.02] border border-white/[0.07] flex items-center justify-between">
                    <span className="font-medium">{d.name}</span>
                    <span className="font-instrument text-[10px] text-[#38B2AC]">
                      {d.framesSent ? `${d.framesSent} frames` : 'LINKED'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: USB DSLR & Bridge Agent */}
        {activeTab === 'usb' && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
            <div className="flex items-center justify-between">
              <span className="label-micro opacity-60">HOST USB CAMERAS & SD MOUNTS</span>
              <button
                id="conn-rescan-usb-btn"
                type="button"
                onClick={scanCameras}
                disabled={isScanning || isStandalone}
                className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] bg-white/5 hover:bg-white/10 border border-white/10 disabled:opacity-40"
              >
                <RefreshCw className={`w-3 h-3 ${isScanning ? 'animate-spin' : ''}`} />
                <span>Re-scan USB</span>
              </button>
            </div>

            {scanError && (
              <div
                role="alert"
                className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-[11px] font-instrument ${
                  isCrimson
                    ? 'bg-red-950/30 border-red-700/60 text-red-300'
                    : 'bg-[#D93829]/10 border-[#D93829]/40 text-[#fca5a5]'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{scanError}</span>
                </span>
                <button
                  type="button"
                  onClick={scanCameras}
                  disabled={isScanning}
                  className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {detectedCameras.length > 0 ? (
              <div className="space-y-2">
                {detectedCameras.map((cam, idx) => (
                  <div key={idx} className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-[#38B2AC]" />
                      <div>
                        <div className="font-semibold">{cam.name}</div>
                        <div className="font-instrument text-[10px] opacity-60">
                          {cam.vendor} · {cam.connection_type.toUpperCase()}
                        </div>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded font-instrument text-[10px] bg-[#38B2AC]/15 text-[#38B2AC]">
                      READY
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-[#E5A93C]/10 border border-[#E5A93C]/30 space-y-1">
                <div className="flex items-center gap-2 font-semibold text-[#E5A93C]">
                  <AlertCircle className="w-4 h-4" />
                  <span>{isStandalone ? 'Running in Cloud Browser Mode' : 'No Direct USB Camera Attached'}</span>
                </div>
                <p className="text-[11px] opacity-80 leading-relaxed">
                  {isStandalone
                    ? 'When using the cloud web app, run the lightweight Python USB Bridge below on the laptop/Raspberry Pi plugged into your Canon, Nikon, Sony, ZWO, or QHY camera to stream directly to your cloud backend.'
                    : 'Plug your DSLR/Mirrorless camera via USB in Manual/Bulb mode, or use the Raspberry Pi / Laptop USB Bridge below.'}
                </p>
              </div>
            )}

            <div className="p-3.5 rounded-xl bg-black border border-white/10 space-y-2 font-instrument text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-[#38B2AC]">MULTI-OS USB BRIDGE COMMAND</span>
                {!isStandalone && (
                  <a
                    href={`${backendUrl || ''}/api/download/camera-agent`}
                    download="astrolink_camera_agent.py"
                    className="flex items-center gap-1 text-[#E5A93C] hover:underline"
                  >
                    <Download className="w-3 h-3" /> Download Script
                  </a>
                )}
              </div>
              <div className="select-all opacity-90 break-all">
                python3 astrolink_camera_agent.py --server {backendUrl || window.location.origin} --pair {effectivePairCode}
              </div>
            </div>
          </div>
        )}

        {/* Tab 3: Live Folder Watcher & Real Calibration Frames */}
        {activeTab === 'folder' && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
            <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold">
                  <HardDrive className="w-4 h-4 text-[#38B2AC]" />
                  <span>Browser Hot-Folder Auto-Stacker</span>
                </div>
                <button
                  id="conn-folder-watch-btn"
                  type="button"
                  onClick={onToggleFolderWatch}
                  className={`px-3.5 py-1.5 rounded-full text-[11px] font-semibold ${
                    folderWatchActive ? 'bg-[#D93829] text-white' : 'bg-[#38B2AC] text-black'
                  }`}
                >
                  {folderWatchActive ? 'Stop Watching' : 'Pick Capture Folder'}
                </button>
              </div>
              <p className="text-[11px] opacity-70 leading-relaxed">
                Point this at your N.I.N.A., ASIAIR, EOS Utility, or SD card DCIM folder. Every new exposure written there stacks automatically in real time.
                {folderWatchActive && folderWatchName ? ` Active: ${folderWatchName}` : ''}
              </p>
            </div>

            {/* Real Master Calibration Frame Bank */}
            <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-3">
              <div className="flex items-center justify-between">
                <span className="label-micro opacity-65">CALIBRATION FRAMES (SUBTRACTED PRE-STACK)</span>
                {(calDark > 0 || calFlat > 0 || calBias > 0) && (
                  <button
                    id="conn-clear-cal-btn"
                    type="button"
                    disabled={calBusy}
                    onClick={() => handleCalibrationClear('all')}
                    className="text-[10px] font-instrument text-[#fca5a5] hover:underline flex items-center gap-1 disabled:opacity-40"
                  >
                    <Trash2 className="w-3 h-3" /> Clear All
                  </button>
                )}
              </div>

              {calError && (
                <div
                  role="alert"
                  className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-[11px] font-instrument ${
                    isCrimson
                      ? 'bg-red-950/30 border-red-700/60 text-red-300'
                      : 'bg-[#D93829]/10 border-[#D93829]/40 text-[#fca5a5]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{calError}</span>
                  </span>
                  {lastCalAction && (
                    <button
                      type="button"
                      disabled={calBusy}
                      onClick={handleRetryCalibration}
                      className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'dark', label: 'Darks', count: calDark, hint: 'Sensor thermal noise' },
                  { id: 'flat', label: 'Flats', count: calFlat, hint: 'Lens dust & vignette' },
                  { id: 'bias', label: 'Biases', count: calBias, hint: 'Readout pattern' },
                ].map((cal) => (
                  <label
                    key={cal.id}
                    className="p-3 rounded-xl border border-white/10 bg-black/60 hover:border-white/25 cursor-pointer flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{cal.label}</span>
                      <span className="font-instrument text-[10px] text-[#E5A93C]">{cal.count}</span>
                    </div>
                    <span className="text-[10px] opacity-55">{cal.hint}</span>
                    <input
                      type="file"
                      multiple
                      disabled={calBusy}
                      accept=".fits,.fit,.cr2,.cr3,.nef,.arw,.dng,.tif,.tiff,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) handleCalibrationUpload(cal.id, e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Tab 4: ASCOM Alpaca & INDI Telescope Mounts */}
        {activeTab === 'mount' && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
            <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-3">
              <div className="flex gap-2">
                {['alpaca', 'indi'].map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      setNetProtocol(p);
                      setNetPort(p === 'alpaca' ? '11111' : '7624');
                    }}
                    className={`flex-1 py-1.5 rounded-lg font-instrument text-[11px] uppercase border ${
                      netProtocol === p ? 'bg-[#E5A93C] text-black border-[#E5A93C] font-semibold' : 'border-white/10 opacity-65'
                    }`}
                  >
                    {p === 'alpaca' ? 'ASCOM Alpaca (:11111)' : 'INDI Server (:7624)'}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={netHost}
                  onChange={(e) => setNetHost(e.target.value)}
                  placeholder="Host IP (e.g. 192.168.4.1)"
                  className="col-span-2 h-9 px-3 rounded-lg bg-black border border-white/15 font-instrument text-xs outline-none"
                />
                <input
                  type="number"
                  value={netPort}
                  onChange={(e) => setNetPort(e.target.value)}
                  placeholder="Port"
                  className="h-9 px-3 rounded-lg bg-black border border-white/15 font-instrument text-xs outline-none"
                />
              </div>

              <button
                id="conn-probe-network-btn"
                type="button"
                onClick={handleProbeNetwork}
                disabled={probingNet}
                className="w-full h-9 rounded-full bg-[#38B2AC] text-black font-semibold text-xs uppercase tracking-wider"
              >
                {probingNet ? 'Scanning Observatory Network...' : 'Scan for Telescopes & Focuser'}
              </button>

              {probeResult && (
                <div className="p-3 rounded-xl bg-black/80 border border-white/10 space-y-2">
                  {probeResult.reachable ? (
                    probeResult.devices?.length ? (
                      probeResult.devices.map((dev, idx) => (
                        <div key={idx} className="flex items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold">{dev.name}</div>
                            <div className="font-instrument text-[10px] opacity-60">{dev.type}</div>
                          </div>
                          {String(dev.type).toLowerCase().includes('telescope') && netProtocol === 'alpaca' && (
                            <button
                              type="button"
                              disabled={connectingMountDev === dev.deviceNumber}
                              onClick={() => handleConnectMount(dev.deviceNumber)}
                              className="px-3 py-1 rounded-lg bg-[#E5A93C] text-black font-semibold text-[10px] disabled:opacity-50"
                            >
                              {connectingMountDev === dev.deviceNumber ? 'Connecting...' : 'Connect GoTo'}
                            </button>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="text-[11px] opacity-75">Server reachable, zero devices configured yet.</div>
                    )
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#fca5a5] font-instrument">
                      <span>{probeResult.error}</span>
                      <button
                        type="button"
                        onClick={handleProbeNetwork}
                        disabled={probingNet}
                        className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              )}

              {mountError && (
                <div
                  role="alert"
                  className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-[11px] font-instrument ${
                    isCrimson
                      ? 'bg-red-950/30 border-red-700/60 text-red-300'
                      : 'bg-[#D93829]/10 border-[#D93829]/40 text-[#fca5a5]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{mountError}</span>
                  </span>
                  {lastMountDev !== null && (
                    <button
                      type="button"
                      disabled={connectingMountDev !== null}
                      onClick={() => handleConnectMount(lastMountDev)}
                      className="px-2.5 py-1 rounded-lg border border-white/15 hover:bg-white/10 text-[10px] shrink-0"
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}

              {mountStatus?.connected && (
                <div className="p-3 rounded-xl bg-[#38B2AC]/10 border border-[#38B2AC]/30 font-instrument text-[11px]">
                  MOUNT LINKED: RA {mountStatus.raHours}h · DEC {mountStatus.decDeg}° · TRACKING {mountStatus.tracking ? 'ON' : 'OFF'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tab 5: Cloud Hosting & Custom Backend Engine */}
        {activeTab === 'cloud' && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
            <div className="p-4 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-3">
              <div className="label-micro opacity-60">PROCESSING ENGINE ENDPOINT</div>
              <p className="text-[11px] opacity-75 leading-relaxed">
                Leave blank to process 100% privately inside your browser (zero server needed), or paste the URL of your deployed Render, Fly.io, Railway, or Docker GPU container for full 32-bit FITS & ONNX neural processing.
              </p>
              <div className="flex gap-2">
                <input
                  id="conn-cloud-url-input"
                  type="url"
                  value={cloudInput}
                  onChange={(e) => setCloudInput(e.target.value)}
                  placeholder="https://your-astrolink-api.onrender.com (blank = local)"
                  className="flex-1 h-9 px-3 rounded-lg bg-black border border-white/15 font-instrument text-xs outline-none"
                />
                <button
                  id="conn-cloud-save-btn"
                  type="button"
                  onClick={handleTestCloud}
                  disabled={testingCloud}
                  className="px-4 h-9 rounded-lg bg-[#E5A93C] text-black font-semibold text-xs"
                >
                  {testingCloud ? 'Testing...' : 'Save & Test'}
                </button>
              </div>
              {cloudTestResult && (
                <div className={`text-[11px] font-instrument ${cloudTestResult.ok ? 'text-[#38B2AC]' : 'text-[#fca5a5]'}`}>
                  {cloudTestResult.msg}
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-2.5">
              <div className="label-micro opacity-60">1-CLICK CLOUD BACKEND DEPLOYMENT TARGETS</div>
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <a
                  href="https://render.com/deploy?repo=https://github.com/achala500/astrolink"
                  target="_blank"
                  rel="noreferrer"
                  className="p-2.5 rounded-xl border border-white/15 bg-black/60 hover:border-[#E5A93C] font-semibold text-center"
                >
                  Deploy on Render
                </a>
                <a
                  href="https://railway.app/template"
                  target="_blank"
                  rel="noreferrer"
                  className="p-2.5 rounded-xl border border-white/15 bg-black/60 hover:border-[#E5A93C] font-semibold text-center"
                >
                  Deploy via railway.json
                </a>
              </div>
              <div className="p-2.5 rounded-xl bg-black border border-white/10 font-instrument text-[10px] select-all">
                docker run -p 8080:8080 ghcr.io/achala500/astrolink:latest
              </div>
            </div>
          </div>
        )}

        <div className="pt-4 mt-2 border-t border-white/[0.08] flex items-center justify-between flex-shrink-0">
          <span
            id="camera-modal-status-footer"
            className={`font-instrument text-[10px] ${
              isOnline || isStandalone ? 'opacity-50' : isCrimson ? 'text-red-400' : 'text-[#E5A93C]'
            }`}
          >
            {isStandalone
              ? 'On-Device Browser Engine'
              : isOnline
                ? 'Station API Connected'
                : isReconnecting
                  ? 'Station Reconnecting...'
                  : 'Station Offline'}
          </span>
          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onClose();
            }}
            className={`px-5 py-2 rounded-full font-semibold text-xs uppercase tracking-wider ${
              isCrimson ? 'bg-red-600 text-black' : 'bg-[#F4F3EF] text-black hover:bg-white'
            }`}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
