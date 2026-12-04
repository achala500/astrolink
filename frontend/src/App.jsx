import React, { useState, useEffect, useRef, useCallback } from 'react';
import EditorialShowcase from './components/EditorialShowcase';
import ObservatoryStudio from './components/ObservatoryStudio';
import { soundEngine } from './utils/audio';

export default function App() {
  // Active View: 'editorial' (Multimedia Website) | 'studio' (Live Observatory Studio)
  const [activeView, setActiveView] = useState('editorial');

  // Theme & OLED 656nm Crimson Mode
  const [isCrimson, setIsCrimson] = useState(() => {
    return localStorage.getItem('astrolink_crimson') === 'true';
  });

  // Intervalometer & Sequence Settings
  const [exposureSeconds, setExposureSeconds] = useState(15);
  const [frameCount, setFrameCount] = useState(60);
  const [delaySeconds, setDelaySeconds] = useState(2.0);
  const [iso, setIso] = useState('1600');
  const [bulbMode, setBulbMode] = useState(false);
  const [isRunning, setIsRunning] = useState(false);

  // Telemetry & WebSocket State
  const [isConnected, setIsConnected] = useState(false);
  const [telemetry, setTelemetry] = useState({
    stackCount: 0,
    totalExp: 0,
    fwhm: 0,
    snrGain: 0,
    qualityScore: 0,
    neuralProvider: 'ONNXRuntime',
    computeMs: 0,
    rejectedFrames: 0,
    clippedPixels: 0,
    ramMb: 0,
    zoneFwhm: null,
    histogram: null,
    renderSettings: null,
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

  const wsRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const prevStackCountRef = useRef(0);
  const wakeLockRef = useRef(null);

  // Clean relative/origin URL resolution (works on :8080, Vite :5173 proxy, and HTTPS reverse proxies)
  const httpUrl = import.meta.env.VITE_BACKEND_URL || '';
  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = import.meta.env.VITE_WS_URL || `${wsProto}//${window.location.host}/ws`;

  const showNotice = useCallback((msg) => {
    setStudioNotice(msg);
    setTimeout(() => setStudioNotice(null), 3500);
  }, []);

  useEffect(() => {
    let unmounted = false;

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
              if (prev && prev.startsWith('blob:')) {
                URL.revokeObjectURL(prev);
              }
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
            // Non-JSON payload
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
  }, [wsUrl]);

  // Initial status fetch so telemetry is populated immediately even before WS push
  useEffect(() => {
    fetch(`${httpUrl}/api/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) {
          setTelemetry((prev) => ({ ...prev, ...data }));
        }
      })
      .catch(() => {});
  }, [httpUrl]);

  // Screen Wake Lock API for uninterrupted observing sessions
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
      if (document.visibilityState === 'visible') {
        requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
      }
    };
  }, []);

  // Offline Geolocation Coordinates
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
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 600000 }
      );
    }
  }, []);

  const sendCommand = useCallback(
    (cmdObj) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(cmdObj));
      } else {
        showNotice('Station link reconnecting...');
      }
    },
    [showNotice]
  );

  const toggleCrimson = useCallback(() => {
    setIsCrimson((prev) => {
      const next = !prev;
      localStorage.setItem('astrolink_crimson', String(next));
      return next;
    });
  }, []);

  const handleStartSequence = () => {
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
    sendCommand({ command: 'RESET_STACK' });
  };

  const handleRunSimulation = useCallback(
    async (target = 'orion') => {
      setActiveView('studio');
      prevStackCountRef.current = 0;
      setPreviewUrl(null);
      setReferencePreviewUrl(null);
      setStarPsf(null);
      setIsRunning(true);

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            command: 'START_SIMULATION',
            target,
            frame_count: 8,
            reset_first: true,
          })
        );
        return;
      }

      try {
        const res = await fetch(`${httpUrl}/api/simulate/burst`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target, frame_count: 8, reset_first: true }),
        });
        if (!res.ok) {
          setIsRunning(false);
          showNotice('Simulation already active.');
        }
      } catch {
        setIsRunning(false);
        showNotice('Could not reach AstroLink station.');
      }
    },
    [httpUrl, showNotice]
  );

  const handleUpdateRenderSettings = useCallback(
    async (patch) => {
      setTelemetry((prev) => ({
        ...prev,
        renderSettings: { ...(prev?.renderSettings || {}), ...patch },
      }));

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            command: 'UPDATE_PIPELINE',
            settings: patch,
          })
        );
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
        showNotice('Could not apply neural grading update.');
      }
    },
    [httpUrl, showNotice]
  );

  const handleInspectStar = useCallback(
    async (x, y) => {
      setLoadingPsf(true);
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            command: 'INSPECT_STAR',
            x: Math.round(x),
            y: Math.round(y),
          })
        );
        return;
      }

      try {
        const res = await fetch(`${httpUrl}/api/inspect/star?x=${Math.round(x)}&y=${Math.round(y)}`);
        if (res.ok) {
          const data = await res.json();
          setStarPsf(data);
        }
      } catch {
        setStarPsf(null);
      } finally {
        setLoadingPsf(false);
      }
    },
    [httpUrl]
  );

  const handleClearStarPsf = useCallback(() => {
    setStarPsf(null);
    setLoadingPsf(false);
  }, []);

  const handleRequestReferencePreview = useCallback(async () => {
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
      // Ignore fetch errors
    }
  }, [httpUrl]);

  if (activeView === 'editorial') {
    return (
      <EditorialShowcase
        isCrimson={isCrimson}
        onToggleCrimson={toggleCrimson}
        onOpenStudio={() => setActiveView('studio')}
        onRunSimulation={handleRunSimulation}
        isConnected={isConnected}
        telemetry={telemetry}
      />
    );
  }

  return (
    <ObservatoryStudio
      isCrimson={isCrimson}
      onToggleCrimson={toggleCrimson}
      onBackEditorial={() => setActiveView('editorial')}
      onRunSimulation={handleRunSimulation}
      telemetry={telemetry}
      isConnected={isConnected}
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
      onUpdateRenderSettings={handleUpdateRenderSettings}
      studioNotice={studioNotice}
      starPsf={starPsf}
      loadingPsf={loadingPsf}
      onInspectStar={handleInspectStar}
      onClearStarPsf={handleClearStarPsf}
      referencePreviewUrl={referencePreviewUrl}
      onRequestReferencePreview={handleRequestReferencePreview}
    />
  );
}
