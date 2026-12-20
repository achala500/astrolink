import React, { useState, useEffect, useRef, useCallback } from 'react';
import EditorialShowcase from './components/EditorialShowcase';
import ObservatoryStudio from './components/ObservatoryStudio';
import SkyMapView from './components/SkyMapView';
import PhoneCameraCapture from './components/PhoneCameraCapture';
import ErrorBoundary from './components/ErrorBoundary';
import { LocalAstroEngine, DEFAULT_LOCAL_RENDER_SETTINGS } from './utils/localAstroEngine';
import { soundEngine } from './utils/audio';

const BACKEND_STORAGE_KEY = 'astrolink_backend_url';

function resolveInitialQueryParams() {
  if (typeof window === 'undefined') return { mode: null, pair: null, backend: null };
  const params = new URLSearchParams(window.location.search);
  return {
    mode: params.get('mode'),
    pair: params.get('pair'),
    backend: params.get('backend'),
  };
}

export default function App() {
  const initialParams = resolveInitialQueryParams();

  // Active View: 'editorial' | 'studio' | 'skymap' | 'camera'
  const [activeView, setActiveView] = useState(() => {
    if (initialParams.mode === 'phone-camera') return 'camera';
    if (initialParams.mode === 'skymap') return 'skymap';
    if (initialParams.mode === 'studio') return 'studio';
    return 'editorial';
  });

  // Backend Endpoint Configuration (auto-detects static GitHub Pages standalone mode unless user links a server)
  const [customBackendUrl, setCustomBackendUrl] = useState(() => {
    if (initialParams.backend) {
      const clean = initialParams.backend.replace(/\/+$/, '');
      localStorage.setItem(BACKEND_STORAGE_KEY, clean);
      return clean;
    }
    return localStorage.getItem(BACKEND_STORAGE_KEY) || '';
  });

  const isGithubPages =
    typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');
  const envBackend = import.meta.env.VITE_BACKEND_URL || '';
  const httpUrl = (customBackendUrl || envBackend || '').replace(/\/+$/, '');
  const [useBrowserEngine, setUseBrowserEngine] = useState(() => isGithubPages && !httpUrl);
  const isStandalone = useBrowserEngine;

  // Theme & OLED 656nm Crimson Mode
  const [isCrimson, setIsCrimson] = useState(() => {
    return localStorage.getItem('astrolink_crimson') === 'true';
  });

  // Intervalometer & Sequence Settings
  const [exposureSeconds, setExposureSeconds] = useState(15);
  const [frameCount, setFrameCount] = useState(30);
  const [delaySeconds, setDelaySeconds] = useState(2.0);
  const [iso, setIso] = useState('1600');
  const [bulbMode, setBulbMode] = useState(false);
  const [isRunning, setIsRunning] = useState(false);

  // Telemetry & Engine State
  // Shared connection state: 'online' | 'reconnecting' | 'offline' | 'standalone'
  const [wsState, setWsState] = useState('reconnecting');
  const [wsReconnectNonce, setWsReconnectNonce] = useState(0);
  const connectionState = isStandalone ? 'standalone' : wsState;
  const isConnected = connectionState === 'online';
  const [telemetry, setTelemetry] = useState({
    stackCount: 0,
    totalExp: 0,
    fwhm: 0,
    snrGain: 0,
    qualityScore: 0,
    neuralProvider: isStandalone ? 'On-Device Browser Engine' : null,
    computeMs: 0,
    rejectedFrames: 0,
    clippedPixels: 0,
    ramMb: 0,
    zoneFwhm: null,
    histogram: null,
    renderSettings: { ...DEFAULT_LOCAL_RENDER_SETTINGS },
    calibration: { darkCount: 0, flatCount: 0, biasCount: 0, ramMb: 0 },
    sessionMetadata: { objectName: '', raHours: null, decDeg: null, focalLengthMm: 200 },
    mount: null,
    pairing: { activeCode: initialParams.pair || null, devices: [] },
    subframes: [],
    alertMessage: null,
    intervalometerRunning: false,
    license: null,
  });

  const [previewUrl, setPreviewUrl] = useState(null);
  const [referencePreviewUrl, setReferencePreviewUrl] = useState(null);
  const [starPsf, setStarPsf] = useState(null);
  const [loadingPsf, setLoadingPsf] = useState(false);
  const [gpsCoords, setGpsCoords] = useState(null);
  const [studioNotice, setStudioNotice] = useState(null);

  // Folder Watch State (showDirectoryPicker)
  const [folderWatchActive, setFolderWatchActive] = useState(false);
  const [folderWatchName, setFolderWatchName] = useState('');
  const folderPollRef = useRef(null);
  const seenFolderFilesRef = useRef(new Set());

  // Undo / Redo Edit History
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });

  const localEngineRef = useRef(new LocalAstroEngine());
  const wsRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);
  const prevStackCountRef = useRef(0);
  const wakeLockRef = useRef(null);

  const showNotice = useCallback((msg) => {
    setStudioNotice(msg);
    setTimeout(() => setStudioNotice(null), 3500);
  }, []);

  // Resolve WebSocket URL from either customBackendUrl or window.location
  const resolveWsUrl = useCallback(() => {
    if (import.meta.env.VITE_WS_URL && !customBackendUrl) {
      return import.meta.env.VITE_WS_URL;
    }
    if (httpUrl) {
      try {
        const u = new URL(httpUrl);
        const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
        return `${proto}//${u.host}/ws`;
      } catch {
        // Fallback below
      }
    }
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}/ws`;
  }, [httpUrl, customBackendUrl]);

  // Connect Backend WebSocket only when NOT running in Browser Engine standalone mode
  useEffect(() => {
    if (isStandalone) {
      if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return undefined;
    }

    let unmounted = false;
    const wsUrl = resolveWsUrl();

    const openSocket = (isManualOrInitial = false) => {
      if (
        unmounted ||
        (wsRef.current &&
          (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING))
      ) {
        return;
      }

      if (isManualOrInitial || hasConnectedOnceRef.current) {
        setWsState('reconnecting');
      }

      try {
        const socket = new WebSocket(wsUrl);
        wsRef.current = socket;
        socket.binaryType = 'blob';

        socket.onopen = () => {
          if (unmounted) return;
          hasConnectedOnceRef.current = true;
          reconnectAttemptRef.current = 0;
          setWsState('online');
        };

        socket.onmessage = (event) => {
          if (event.data instanceof Blob) {
            const objectUrl = URL.createObjectURL(event.data);
            setPreviewUrl((prev) => {
              if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
              return objectUrl;
            });
            return;
          }

          try {
            const data = JSON.parse(event.data);
            if (data.type === 'telemetry') {
              if (data.stackCount > prevStackCountRef.current && data.stackCount > 0) {
                soundEngine.playFrameCaptured();
              }
              prevStackCountRef.current = data.stackCount ?? 0;
              if (data.intervalometerRunning !== undefined) {
                setIsRunning(Boolean(data.intervalometerRunning));
              }
              setTelemetry(data);
              if (data.preview && typeof data.preview === 'string') {
                setPreviewUrl(data.preview);
              } else if (data.stackCount === 0 && data.preview === null) {
                setPreviewUrl(null);
              }
            } else if (data.type === 'star_psf') {
              setStarPsf(data.data || null);
              setLoadingPsf(false);
            } else if (data.type === 'reference_preview') {
              setReferencePreviewUrl(data.preview || null);
            }
          } catch {
            // Ignore malformed message
          }
        };

        socket.onerror = () => {
          socket.close();
        };

        socket.onclose = () => {
          if (wsRef.current === socket) {
            wsRef.current = null;
          }
          if (!unmounted) {
            setIsRunning(false);
            setWsState('offline');
            const backoff = Math.min(1000 * Math.pow(2, reconnectAttemptRef.current), 8000);
            reconnectAttemptRef.current += 1;
            reconnectTimeoutRef.current = setTimeout(() => openSocket(false), backoff);
          }
        };
      } catch {
        if (!unmounted) {
          setIsRunning(false);
          setWsState('offline');
          reconnectTimeoutRef.current = setTimeout(() => openSocket(false), 3000);
        }
      }
    };

    openSocket(true);
    return () => {
      unmounted = true;
      if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [isStandalone, resolveWsUrl, wsReconnectNonce]);

  const handleRetryLink = useCallback(() => {
    soundEngine.playClick();
    setUseBrowserEngine(false);
    reconnectAttemptRef.current = 0;
    if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setWsState('reconnecting');
    setWsReconnectNonce((n) => n + 1);
  }, []);

  const handleUseBrowserEngine = useCallback(() => {
    soundEngine.playClick();
    setIsRunning(false);
    setUseBrowserEngine(true);
    const localTel = localEngineRef.current.buildTelemetry();
    setTelemetry((prev) => ({
      ...prev,
      ...localTel,
      neuralProvider: 'On-Device Browser Engine',
      sessionMetadata: prev.sessionMetadata,
      license: prev.license,
      pairing: prev.pairing,
    }));
    showNotice('Switched to On-Device Browser Engine.');
  }, [showNotice]);

  // Initial /api/status fetch when backend active
  useEffect(() => {
    if (isStandalone) return;
    fetch(`${httpUrl}/api/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setTelemetry((prev) => ({ ...prev, ...data }));
      })
      .catch(() => {});
  }, [httpUrl, isStandalone]);

  // Register QR-paired phone automatically when landing via ?mode=phone-camera&pair=CODE
  useEffect(() => {
    if (isStandalone || !initialParams.pair) return;
    fetch(`${httpUrl}/api/pair/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: initialParams.pair,
        deviceName: 'Mobile Phone Camera',
        deviceKind: 'phone',
      }),
    }).catch(() => {});
  }, [httpUrl, isStandalone, initialParams.pair]);

  // Screen Wake Lock API for uninterrupted observing nights
  useEffect(() => {
    const requestWakeLock = async () => {
      if ('wakeLock' in navigator) {
        try {
          wakeLockRef.current = await navigator.wakeLock.request('screen');
        } catch {
          // Unsupported or rejected
        }
      }
    };
    requestWakeLock();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') requestWakeLock();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLockRef.current) wakeLockRef.current.release().catch(() => {});
    };
  }, []);

  // Offline Browser Geolocation (Strictly passive, gracefully falls back if declined)
  useEffect(() => {
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setGpsCoords({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            alt: pos.coords.altitude,
          });
        },
        () => {},
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 }
      );
    }
  }, []);

  const sendCommand = useCallback(
    (cmdObj) => {
      if (isStandalone) return false;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(cmdObj));
        return true;
      }
      showNotice('Station offline. Reconnect or switch to Browser Engine.');
      return false;
    },
    [isStandalone, showNotice]
  );

  const toggleCrimson = useCallback(() => {
    setIsCrimson((prev) => {
      const next = !prev;
      localStorage.setItem('astrolink_crimson', String(next));
      return next;
    });
  }, []);

  const handleStartSequence = () => {
    if (isStandalone) {
      setActiveView('camera');
      return;
    }
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setIsRunning(false);
      showNotice('Station link offline. Retry Link or switch to Browser Engine.');
      return;
    }
    const sent = sendCommand({
      command: 'START_SEQUENCE',
      exposure_seconds: Number(exposureSeconds),
      frame_count: Number(frameCount),
      delay_seconds: Number(delaySeconds),
      iso: iso === 'Auto' ? null : iso,
      bulb_mode: Boolean(bulbMode),
    });
    if (sent) {
      setIsRunning(true);
    }
  };

  const handleStopSequence = () => {
    setIsRunning(false);
    sendCommand({ command: 'STOP_SEQUENCE' });
  };

  const handleResetStack = () => {
    prevStackCountRef.current = 0;
    setPreviewUrl(null);
    setReferencePreviewUrl(null);
    setStarPsf(null);
    if (isStandalone) {
      localEngineRef.current.reset();
      setTelemetry(localEngineRef.current.buildTelemetry());
      return;
    }
    sendCommand({ command: 'RESET_STACK' });
  };

  const applyRenderPatch = useCallback(
    async (patch, recordHistory = true) => {
      if (recordHistory) {
        const snapshot = { ...(telemetry.renderSettings || DEFAULT_LOCAL_RENDER_SETTINGS) };
        undoStackRef.current.push(snapshot);
        if (undoStackRef.current.length > 30) undoStackRef.current.shift();
        redoStackRef.current = [];
        setHistoryCounts({ undo: undoStackRef.current.length, redo: 0 });
      }

      if (isStandalone) {
        const rendered = localEngineRef.current.renderMaster(patch);
        setTelemetry((prev) => ({ ...prev, ...rendered.telemetry }));
        if (rendered.preview) setPreviewUrl(rendered.preview);
        return;
      }

      setTelemetry((prev) => ({
        ...prev,
        renderSettings: { ...(prev?.renderSettings || {}), ...patch },
      }));

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ command: 'UPDATE_PIPELINE', settings: patch }));
        return;
      }

      try {
        const res = await fetch(`${httpUrl}/api/reprocess`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.telemetry) setTelemetry(data.telemetry);
          if (data.preview) setPreviewUrl(data.preview);
        }
      } catch {
        showNotice('Could not apply grading update.');
      }
    },
    [httpUrl, isStandalone, showNotice, telemetry.renderSettings]
  );

  const handleAutoEnhance = useCallback(async () => {
    const snapshot = { ...(telemetry.renderSettings || DEFAULT_LOCAL_RENDER_SETTINGS) };
    undoStackRef.current.push(snapshot);
    if (undoStackRef.current.length > 30) undoStackRef.current.shift();
    redoStackRef.current = [];
    setHistoryCounts({ undo: undoStackRef.current.length, redo: 0 });

    if (isStandalone) {
      const rendered = localEngineRef.current.autoEnhance();
      setTelemetry((prev) => ({ ...prev, ...rendered.telemetry }));
      if (rendered.preview) setPreviewUrl(rendered.preview);
      return;
    }

    try {
      const res = await fetch(`${httpUrl}/api/auto-enhance`, { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (data.telemetry) setTelemetry(data.telemetry);
        if (data.preview) setPreviewUrl(data.preview);
      }
    } catch {
      showNotice('Auto-Fix unavailable until frames are stacked.');
    }
  }, [httpUrl, isStandalone, showNotice, telemetry.renderSettings]);

  const handleUndo = useCallback(() => {
    if (!undoStackRef.current.length) return;
    const prevSettings = undoStackRef.current.pop();
    redoStackRef.current.push({ ...(telemetry.renderSettings || DEFAULT_LOCAL_RENDER_SETTINGS) });
    setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    applyRenderPatch(prevSettings, false);
  }, [applyRenderPatch, telemetry.renderSettings]);

  const handleRedo = useCallback(() => {
    if (!redoStackRef.current.length) return;
    const nextSettings = redoStackRef.current.pop();
    undoStackRef.current.push({ ...(telemetry.renderSettings || DEFAULT_LOCAL_RENDER_SETTINGS) });
    setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    applyRenderPatch(nextSettings, false);
  }, [applyRenderPatch, telemetry.renderSettings]);

  const ingestSingleFile = useCallback(
    async (file, frameType = 'light', expSeconds = 15.0, pairCode = null) => {
      if (isStandalone) {
        try {
          if (frameType !== 'light') {
            const cal = await localEngineRef.current.addCalibrationFile(frameType, file);
            setTelemetry((prev) => ({ ...prev, calibration: cal }));
            return { ok: true, telemetry: { calibration: cal } };
          }
          const res = await localEngineRef.current.ingestFile(file, expSeconds);
          if (res?.accepted) {
            setTelemetry((prev) => ({ ...prev, ...res.telemetry }));
            if (res.preview) setPreviewUrl(res.preview);
            return { ok: true, telemetry: res.telemetry };
          }
          const reason = res?.reason || 'Frame rejected by On-Device Browser Engine';
          return { ok: false, error: reason, reason, details: res?.details, telemetry: res?.telemetry };
        } catch (err) {
          const msg = err?.message || `Failed to decode ${file?.name || 'frame'}`;
          return { ok: false, error: msg, reason: msg };
        }
      }

      const formData = new FormData();
      formData.append('file', file);

      if (frameType !== 'light') {
        try {
          const r = await fetch(`${httpUrl}/api/calibration/upload?frame_type=${frameType}`, {
            method: 'POST',
            body: formData,
          });
          const data = await r.json().catch(() => null);
          if (r.ok) {
            if (data?.telemetry) setTelemetry(data.telemetry);
            return { ok: true, telemetry: data?.telemetry };
          }
          if (data?.telemetry) setTelemetry(data.telemetry);
          const reason = data?.reason || data?.detail || `Calibration upload failed (HTTP ${r.status})`;
          return { ok: false, error: reason, reason, details: data?.details, telemetry: data?.telemetry };
        } catch (err) {
          const msg = err?.message || 'Station unreachable while uploading calibration frame.';
          return { ok: false, error: msg, reason: msg };
        }
      }

      const qp = new URLSearchParams({ exposure_seconds: String(expSeconds || 15) });
      if (pairCode) qp.set('pair_code', pairCode);

      try {
        const r = await fetch(`${httpUrl}/api/upload?${qp.toString()}`, { method: 'POST', body: formData });
        const data = await r.json().catch(() => null);
        if (r.ok) {
          if (data?.telemetry) setTelemetry(data.telemetry);
          if (data?.preview) setPreviewUrl(data.preview);
          return { ok: true, telemetry: data?.telemetry };
        }
        if (data?.telemetry) {
          setTelemetry(data.telemetry);
        }
        const reason = data?.reason || data?.detail || `Upload rejected (HTTP ${r.status})`;
        return {
          ok: false,
          error: reason,
          reason,
          details: data?.details,
          telemetry: data?.telemetry,
        };
      } catch (err) {
        const msg = err?.message || 'Network error: station backend unreachable.';
        return { ok: false, error: msg, reason: msg };
      }
    },
    [httpUrl, isStandalone]
  );

  const handleUploadFiles = useCallback(
    async (files, onProgress = null) => {
      let successCount = 0;
      let failedCount = 0;
      const errors = [];
      for (let i = 0; i < files.length; i++) {
        const result = await ingestSingleFile(files[i], 'light', exposureSeconds, initialParams.pair);
        if (result?.ok) {
          successCount++;
        } else {
          failedCount++;
          errors.push({
            fileName: files[i]?.name || `Frame ${i + 1}`,
            reason: result?.reason || result?.error || 'Upload failed',
            details: result?.details,
          });
        }
        if (onProgress) onProgress(i, files[i].name);
      }
      return {
        successCount,
        failedCount,
        totalCount: files.length,
        errors,
        lastReason: errors.length > 0 ? errors[errors.length - 1].reason : null,
      };
    },
    [exposureSeconds, ingestSingleFile, initialParams.pair]
  );

  const handleUploadCalibration = useCallback(
    async (frameType, fileList) => {
      const files = Array.from(fileList || []);
      let count = 0;
      let lastError = null;
      for (const f of files) {
        const res = await ingestSingleFile(f, frameType, exposureSeconds);
        if (res?.ok) {
          count++;
        } else {
          lastError = res?.reason || res?.error || `Failed to load ${f.name}`;
        }
      }
      if (count > 0 && !lastError) {
        showNotice(`Loaded ${count} ${frameType} calibration frame(s)`);
        return { ok: true, count, total: files.length };
      }
      if (count > 0 && lastError) {
        showNotice(`Loaded ${count}/${files.length} ${frameType} frame(s): ${lastError}`);
        return { ok: false, count, total: files.length, error: lastError };
      }
      const errMsg = lastError || `Failed to upload ${frameType} calibration frame(s).`;
      showNotice(errMsg);
      return { ok: false, count: 0, total: files.length, error: errMsg };
    },
    [exposureSeconds, ingestSingleFile, showNotice]
  );

  const handleClearCalibration = useCallback(
    async (frameType = 'all') => {
      if (isStandalone) {
        try {
          const cal = localEngineRef.current.clearCalibration(frameType);
          setTelemetry((prev) => ({ ...prev, calibration: cal }));
          return { ok: true };
        } catch (err) {
          return { ok: false, error: err?.message || 'Failed to clear local calibration frames.' };
        }
      }
      try {
        const r = await fetch(`${httpUrl}/api/calibration/clear`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frame_type: frameType }),
        });
        const data = await r.json().catch(() => null);
        if (r.ok) {
          if (data?.telemetry) setTelemetry(data.telemetry);
          return { ok: true };
        }
        const errMsg = data?.detail || data?.reason || `Failed to clear calibration (HTTP ${r.status})`;
        return { ok: false, error: errMsg };
      } catch (err) {
        return { ok: false, error: err?.message || 'Station unreachable while clearing calibration.' };
      }
    },
    [httpUrl, isStandalone]
  );

  // Live Browser Directory Watch (File System Access API)
  const handleToggleFolderWatch = useCallback(async () => {
    if (folderWatchActive) {
      if (folderPollRef.current) clearInterval(folderPollRef.current);
      folderPollRef.current = null;
      setFolderWatchActive(false);
      setFolderWatchName('');
      showNotice('Folder watcher stopped.');
      return;
    }

    if (typeof window.showDirectoryPicker !== 'function') {
      showNotice('Live Folder Picker requires Chrome/Edge/Android, or run astrolink_camera_agent.py.');
      return;
    }

    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
      seenFolderFilesRef.current = new Set();
      setFolderWatchName(dirHandle.name || 'Watched Folder');
      setFolderWatchActive(true);
      showNotice(`Watching "${dirHandle.name}" for new exposures...`);

      const allowed = /\.(fits?|cr2|cr3|nef|arw|dng|tiff?|jpe?g|png|webp)$/i;
      const scanDir = async () => {
        try {
          for await (const entry of dirHandle.values()) {
            if (entry.kind === 'file' && allowed.test(entry.name) && !seenFolderFilesRef.current.has(entry.name)) {
              seenFolderFilesRef.current.add(entry.name);
              const file = await entry.getFile();
              if (file.size > 0) {
                await ingestSingleFile(file, 'light', exposureSeconds);
              }
            }
          }
        } catch {
          // Directory handle error
        }
      };

      await scanDir();
      folderPollRef.current = setInterval(scanDir, 2200);
    } catch {
      // User cancelled picker
    }
  }, [exposureSeconds, folderWatchActive, ingestSingleFile, showNotice]);

  useEffect(() => {
    return () => {
      if (folderPollRef.current) clearInterval(folderPollRef.current);
    };
  }, []);

  const handleSaveMetadata = useCallback(
    async (metaPatch) => {
      setTelemetry((prev) => ({
        ...prev,
        sessionMetadata: { ...(prev.sessionMetadata || {}), ...metaPatch },
      }));
      if (isStandalone) return;
      try {
        await fetch(`${httpUrl}/api/session/metadata`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(metaPatch),
        });
      } catch {
        // Ignore offline save failure
      }
    },
    [httpUrl, isStandalone]
  );

  const handleInspectStar = useCallback(
    async (x, y) => {
      setLoadingPsf(true);
      if (isStandalone) {
        setStarPsf(localEngineRef.current.inspectStarAt(x, y));
        setLoadingPsf(false);
        return;
      }
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ command: 'INSPECT_STAR', x: Math.round(x), y: Math.round(y) }));
        return;
      }
      try {
        const res = await fetch(`${httpUrl}/api/inspect/star?x=${Math.round(x)}&y=${Math.round(y)}`);
        if (res.ok) setStarPsf(await res.json());
      } catch {
        setStarPsf(null);
      } finally {
        setLoadingPsf(false);
      }
    },
    [httpUrl, isStandalone]
  );

  const handleRequestReferencePreview = useCallback(async () => {
    if (isStandalone) {
      setReferencePreviewUrl(localEngineRef.current.refPreviewUrl || null);
      return;
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ command: 'GET_REFERENCE_PREVIEW' }));
      return;
    }
    try {
      const res = await fetch(`${httpUrl}/api/preview/reference?t=${Date.now()}`);
      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        setReferencePreviewUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return url;
        });
      }
    } catch {
      // Ignore fetch failure
    }
  }, [httpUrl, isStandalone]);

  const handleSaveBackendUrl = useCallback((url) => {
    const clean = (url || '').trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(BACKEND_STORAGE_KEY, clean);
      setUseBrowserEngine(false);
    } else {
      localStorage.removeItem(BACKEND_STORAGE_KEY);
    }
    setCustomBackendUrl(clean);
  }, []);

  const handleLicenseUpdated = useCallback((license) => {
    setTelemetry((prev) => ({ ...prev, license }));
  }, []);

  if (activeView === 'skymap') {
    return (
      <ErrorBoundary variant="fullscreen" regionName="Sky Map" isCrimson={isCrimson} onReset={() => setActiveView('studio')}>
        <SkyMapView
          isCrimson={isCrimson}
          gpsCoords={gpsCoords}
          backendUrl={httpUrl}
          mountStatus={telemetry.mount}
          activeTarget={telemetry.sessionMetadata}
          onBack={() => setActiveView('studio')}
          onSelectTarget={(meta, goStudio = true) => {
            handleSaveMetadata({
              objectName: meta.name,
              raHours: meta.raHours,
              decDeg: meta.decDeg,
              focalLengthMm: meta.focalLengthMm,
              siteLat: meta.siteLat,
              siteLon: meta.siteLon,
            });
            showNotice(`Tracking ${meta.name}`);
            if (goStudio) setActiveView('studio');
          }}
          onOpenCamera={() => setActiveView('camera')}
        />
      </ErrorBoundary>
    );
  }

  if (activeView === 'camera') {
    return (
      <ErrorBoundary variant="fullscreen" regionName="Phone Camera" isCrimson={isCrimson} onReset={() => setActiveView('studio')}>
        <PhoneCameraCapture
          isCrimson={isCrimson}
          pairCode={initialParams.pair || telemetry.pairing?.activeCode}
          activeTargetName={telemetry.sessionMetadata?.objectName}
          onBack={() => setActiveView('studio')}
          onCaptureFile={ingestSingleFile}
        />
      </ErrorBoundary>
    );
  }

  if (activeView === 'editorial') {
    return (
      <ErrorBoundary variant="fullscreen" regionName="Observatory Showcase" isCrimson={isCrimson}>
        <EditorialShowcase
          isCrimson={isCrimson}
          onToggleCrimson={toggleCrimson}
          onOpenStudio={() => setActiveView('studio')}
          onOpenSkyMap={() => setActiveView('skymap')}
          onOpenPhoneCamera={() => setActiveView('camera')}
          isConnected={isConnected}
          isStandalone={isStandalone}
          connectionState={connectionState}
          gpsCoords={gpsCoords}
          telemetry={telemetry}
        />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary variant="fullscreen" regionName="Observatory Studio" isCrimson={isCrimson}>
      <ObservatoryStudio
        isCrimson={isCrimson}
        onToggleCrimson={toggleCrimson}
        onBackEditorial={() => setActiveView('editorial')}
        onOpenSkyMap={() => setActiveView('skymap')}
        onOpenPhoneCamera={() => setActiveView('camera')}
        telemetry={telemetry}
        isConnected={isConnected}
        isStandalone={isStandalone}
        connectionState={connectionState}
        onRetryLink={handleRetryLink}
        onUseBrowserEngine={handleUseBrowserEngine}
        onLicenseUpdated={handleLicenseUpdated}
        previewUrl={previewUrl}
        gpsCoords={gpsCoords}
        backendUrl={httpUrl}
        isRunning={isRunning}
        exposureSeconds={exposureSeconds}
        setExposureSeconds={setExposureSeconds}
        frameCount={frameCount}
        setFrameCount={setFrameCount}
        delaySeconds={delaySeconds}
        setDelaySeconds={setDelaySeconds}
        iso={iso}
        setIso={setIso}
        bulbMode={bulbMode}
        setBulbMode={setBulbMode}
        onStartSequence={handleStartSequence}
        onStopSequence={handleStopSequence}
        onResetStack={handleResetStack}
        onUploadFiles={handleUploadFiles}
        onUpdateRenderSettings={(patch) => applyRenderPatch(patch, true)}
        onAutoEnhance={handleAutoEnhance}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={historyCounts.undo > 0}
        canRedo={historyCounts.redo > 0}
        onUploadCalibration={handleUploadCalibration}
        onClearCalibration={handleClearCalibration}
        onSaveMetadata={handleSaveMetadata}
        onSaveBackendUrl={handleSaveBackendUrl}
        onMountConnected={(m) => setTelemetry((p) => ({ ...p, mount: m }))}
        onExportLocal={(fmt, proc) => localEngineRef.current.exportBlob(fmt, proc)}
        folderWatchActive={folderWatchActive}
        folderWatchName={folderWatchName}
        onToggleFolderWatch={handleToggleFolderWatch}
        studioNotice={studioNotice}
        starPsf={starPsf}
        loadingPsf={loadingPsf}
        onInspectStar={handleInspectStar}
        onClearStarPsf={() => {
          setStarPsf(null);
          setLoadingPsf(false);
        }}
        referencePreviewUrl={referencePreviewUrl}
        onRequestReferencePreview={handleRequestReferencePreview}
      />
    </ErrorBoundary>
  );
}
