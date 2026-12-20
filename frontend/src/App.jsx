import React, { useState, useEffect, useRef, useCallback } from 'react';
import EditorialShowcase from './components/EditorialShowcase';
import ObservatoryStudio from './components/ObservatoryStudio';
import SkyMapView from './components/SkyMapView';
import PhoneCameraCapture from './components/PhoneCameraCapture';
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
  const isStandalone = isGithubPages && !httpUrl;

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
  const [isConnected, setIsConnected] = useState(false);
  const [telemetry, setTelemetry] = useState({
    stackCount: 0,
    totalExp: 0,
    fwhm: 0,
    snrGain: 0,
    qualityScore: 0,
    neuralProvider: isStandalone ? 'On-Device Browser Engine' : 'ONNXRuntime',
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
    pairing: { activeSessionCount: 0, devices: [] },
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
  const [hostPairCode, setHostPairCode] = useState(initialParams.pair || null);
  const uploadTokenRef = useRef(null);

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

  // Connect Backend WebSocket only when NOT running in standalone static HTTPS mode
  useEffect(() => {
    if (isStandalone) {
      return undefined;
    }

    let unmounted = false;
    const wsUrl = resolveWsUrl();

    const openSocket = () => {
      if (
        unmounted ||
        (wsRef.current &&
          (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING))
      ) {
        return;
      }

      try {
        const socket = new WebSocket(wsUrl);
        wsRef.current = socket;
        socket.binaryType = 'blob';

        socket.onopen = () => {
          setIsConnected(true);
          reconnectAttemptRef.current = 0;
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
          setIsConnected(false);
          wsRef.current = null;
          if (!unmounted) {
            const backoff = Math.min(1000 * Math.pow(2, reconnectAttemptRef.current), 8000);
            reconnectAttemptRef.current += 1;
            reconnectTimeoutRef.current = setTimeout(openSocket, backoff);
          }
        };
      } catch {
        setIsConnected(false);
        if (!unmounted) {
          reconnectTimeoutRef.current = setTimeout(openSocket, 3000);
        }
      }
    };

    openSocket();
    return () => {
      unmounted = true;
      if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, [isStandalone, resolveWsUrl]);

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
    let cancelled = false;
    fetch(`${httpUrl}/api/pair/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: initialParams.pair,
        deviceName: 'Mobile Phone Camera',
        deviceKind: 'phone',
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.uploadToken) {
          uploadTokenRef.current = data.uploadToken;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [httpUrl, isStandalone, initialParams.pair]);

  // Ensure an authorized upload token exists (either from QR pair join or host-issued local session)
  const ensureUploadToken = useCallback(async () => {
    if (uploadTokenRef.current) return uploadTokenRef.current;

    if (initialParams.pair) {
      const joinRes = await fetch(`${httpUrl}/api/pair/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: initialParams.pair,
          deviceName: 'Mobile Phone Camera',
          deviceKind: 'phone',
        }),
      });
      if (joinRes.ok) {
        const joinData = await joinRes.json();
        if (joinData?.uploadToken) {
          uploadTokenRef.current = joinData.uploadToken;
          return joinData.uploadToken;
        }
      }
      return null;
    }

    const createRes = await fetch(`${httpUrl}/api/pair/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetName: telemetry.sessionMetadata?.objectName || '' }),
    });
    if (!createRes.ok) return null;
    const created = await createRes.json();
    if (!created?.code) return null;
    setHostPairCode(created.code);

    const joinRes = await fetch(`${httpUrl}/api/pair/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: created.code,
        deviceName: 'Host Studio',
        deviceKind: 'host',
      }),
    });
    if (!joinRes.ok) return null;
    const joinData = await joinRes.json();
    if (joinData?.uploadToken) {
      uploadTokenRef.current = joinData.uploadToken;
      return joinData.uploadToken;
    }
    return null;
  }, [httpUrl, initialParams.pair, telemetry.sessionMetadata?.objectName]);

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
      if (isStandalone) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(cmdObj));
      } else {
        showNotice('Station link reconnecting...');
      }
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
    setIsRunning(true);
    sendCommand({
      command: 'START_SEQUENCE',
      exposure_seconds: Number(exposureSeconds),
      frame_count: Number(frameCount),
      delay_seconds: Number(delaySeconds),
      iso: iso === 'Auto' ? null : iso,
      bulb_mode: Boolean(bulbMode),
    });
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
    async (file, frameType = 'light', expSeconds = 15.0) => {
      if (isStandalone) {
        if (frameType !== 'light') {
          const cal = await localEngineRef.current.addCalibrationFile(frameType, file);
          setTelemetry((prev) => ({ ...prev, calibration: cal }));
          return true;
        }
        const res = await localEngineRef.current.ingestFile(file, expSeconds);
        if (res.accepted) {
          setTelemetry((prev) => ({ ...prev, ...res.telemetry }));
          if (res.preview) setPreviewUrl(res.preview);
          return true;
        }
        return false;
      }

      const buildFormData = () => {
        const fd = new FormData();
        fd.append('file', file);
        return fd;
      };

      if (frameType !== 'light') {
        const r = await fetch(`${httpUrl}/api/calibration/upload?frame_type=${frameType}`, {
          method: 'POST',
          body: buildFormData(),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.telemetry) setTelemetry(data.telemetry);
          return true;
        }
        return false;
      }

      let token = await ensureUploadToken();
      if (!token) return false;

      const qp = new URLSearchParams({ exposure_seconds: String(expSeconds || 15) });
      let r = await fetch(`${httpUrl}/api/upload?${qp.toString()}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: buildFormData(),
      });

      // If a host-issued token expired, refresh once and retry
      if (r.status === 401 && !initialParams.pair) {
        uploadTokenRef.current = null;
        token = await ensureUploadToken();
        if (token) {
          r = await fetch(`${httpUrl}/api/upload?${qp.toString()}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: buildFormData(),
          });
        }
      }

      if (r.ok) {
        const data = await r.json();
        if (data.telemetry) setTelemetry(data.telemetry);
        if (data.preview) setPreviewUrl(data.preview);
        return true;
      }
      return false;
    },
    [ensureUploadToken, httpUrl, initialParams.pair, isStandalone]
  );

  const handleUploadFiles = useCallback(
    async (files, onProgress = null) => {
      let okCount = 0;
      for (let i = 0; i < files.length; i++) {
        const ok = await ingestSingleFile(files[i], 'light', exposureSeconds);
        if (ok) okCount++;
        if (onProgress) onProgress(i, files[i].name);
      }
      return okCount;
    },
    [exposureSeconds, ingestSingleFile]
  );

  const handleUploadCalibration = useCallback(
    async (frameType, fileList) => {
      const files = Array.from(fileList || []);
      let count = 0;
      for (const f of files) {
        if (await ingestSingleFile(f, frameType, exposureSeconds)) count++;
      }
      showNotice(`Loaded ${count} ${frameType} calibration frame(s)`);
    },
    [exposureSeconds, ingestSingleFile, showNotice]
  );

  const handleClearCalibration = useCallback(
    async (frameType = 'all') => {
      if (isStandalone) {
        const cal = localEngineRef.current.clearCalibration(frameType);
        setTelemetry((prev) => ({ ...prev, calibration: cal }));
        return;
      }
      try {
        const r = await fetch(`${httpUrl}/api/calibration/clear`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frame_type: frameType }),
        });
        if (r.ok) {
          const data = await r.json();
          if (data.telemetry) setTelemetry(data.telemetry);
        }
      } catch {
        // Ignore clear error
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
    if (clean) localStorage.setItem(BACKEND_STORAGE_KEY, clean);
    else localStorage.removeItem(BACKEND_STORAGE_KEY);
    setCustomBackendUrl(clean);
  }, []);

  if (activeView === 'skymap') {
    return (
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
    );
  }

  if (activeView === 'camera') {
    return (
      <PhoneCameraCapture
        isCrimson={isCrimson}
        pairCode={initialParams.pair || hostPairCode}
        activeTargetName={telemetry.sessionMetadata?.objectName}
        onBack={() => setActiveView('studio')}
        onCaptureFile={ingestSingleFile}
      />
    );
  }

  if (activeView === 'editorial') {
    return (
      <EditorialShowcase
        isCrimson={isCrimson}
        onToggleCrimson={toggleCrimson}
        onOpenStudio={() => setActiveView('studio')}
        onOpenSkyMap={() => setActiveView('skymap')}
        onOpenPhoneCamera={() => setActiveView('camera')}
        isConnected={isConnected}
        isStandalone={isStandalone}
        gpsCoords={gpsCoords}
        telemetry={telemetry}
      />
    );
  }

  return (
    <ObservatoryStudio
      isCrimson={isCrimson}
      onToggleCrimson={toggleCrimson}
      onBackEditorial={() => setActiveView('editorial')}
      onOpenSkyMap={() => setActiveView('skymap')}
      onOpenPhoneCamera={() => setActiveView('camera')}
      telemetry={telemetry}
      isConnected={isConnected}
      isStandalone={isStandalone}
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
      hostPairCode={hostPairCode}
      onPairCodeCreated={setHostPairCode}
    />
  );
}
