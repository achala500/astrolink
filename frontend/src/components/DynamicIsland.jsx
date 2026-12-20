import React, { useState, useEffect, useRef } from 'react';
import {
  Wifi,
  WifiOff,
  Sparkles,
  Activity,
  Clock,
  Layers,
  AlertTriangle,
  Wind,
  Cloud,
  Eye,
  ChevronDown,
  Volume2,
  VolumeX,
  Compass,
  Cpu,
  Ban,
  RefreshCw,
  X,
} from 'lucide-react';

export default function DynamicIsland({
  telemetry,
  isConnected,
  connectionState,
  onRetryLink,
  onUseBrowserEngine,
  isCrimson,
  audioEnabled,
  onToggleAudio,
  gpsCoords,
  onPlayWarning,
}) {
  const [expanded, setExpanded] = useState(false);
  const [dismissedMsg, setDismissedMsg] = useState(null);
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);

  const effectiveState = connectionState || (isConnected ? 'online' : 'offline');
  const isOnline = effectiveState === 'online';
  const isStandalone = effectiveState === 'standalone';
  const isReconnecting = effectiveState === 'reconnecting';
  const isOffline = effectiveState === 'offline';
  const isLinkReady = isOnline || isStandalone;

  const prevStateRef = useRef(effectiveState);
  useEffect(() => {
    if (prevStateRef.current !== effectiveState && (effectiveState === 'offline' || effectiveState === 'reconnecting')) {
      setRecoveryDismissed(false);
    }
    prevStateRef.current = effectiveState;
  }, [effectiveState]);

  const stackCount = telemetry?.stackCount ?? 0;
  const totalExp = telemetry?.totalExp ?? 0;
  const fwhm = telemetry?.fwhm ?? 0;
  const snrGain = telemetry?.snrGain ?? 0;
  const qualityScore = telemetry?.qualityScore ?? 0;
  const neuralProvider = telemetry?.neuralProvider || (isStandalone ? 'On-Device Browser Engine' : null);
  const computeMs = telemetry?.computeMs ?? 0;
  const ramMb = telemetry?.ramMb ?? 0;
  const alertMessage = telemetry?.alertMessage ?? null;
  const isRunning = isLinkReady && Boolean(telemetry?.intervalometerRunning);

  const formatDuration = (seconds) => {
    const s = Math.floor(seconds);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}h ${mins.toString().padStart(2, '0')}m`;
    }
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  let activeAlert = null;
  if (alertMessage && alertMessage !== dismissedMsg) {
    const lower = alertMessage.toLowerCase();
    if (lower.includes('eccentricity') || lower.includes('wind') || lower.includes('jitter')) {
      activeAlert = {
        title: 'Frame Skipped',
        subtitle: alertMessage,
        icon: Wind,
        color: isCrimson ? 'text-red-400' : 'text-[#E5A93C]',
      };
    } else if (lower.includes('cloud') || lower.includes('star count') || lower.includes('alignment')) {
      activeAlert = {
        title: 'Passing Clouds Detected',
        subtitle: alertMessage,
        icon: Cloud,
        color: isCrimson ? 'text-red-400' : 'text-[#38B2AC]',
      };
    } else if (lower.includes('fwhm') || lower.includes('dew') || lower.includes('blur')) {
      activeAlert = {
        title: 'Optics Focus Drift',
        subtitle: alertMessage,
        icon: Eye,
        color: isCrimson ? 'text-red-400' : 'text-[#E5A93C]',
      };
    } else {
      activeAlert = {
        title: 'Station Telemetry Notice',
        subtitle: alertMessage,
        icon: AlertTriangle,
        color: isCrimson ? 'text-red-400' : 'text-[#F4F3EF]',
      };
    }
  }

  useEffect(() => {
    if (!alertMessage) return undefined;
    if (onPlayWarning) onPlayWarning();

    const timer = setTimeout(() => {
      setDismissedMsg(alertMessage);
    }, 6500);
    return () => clearTimeout(timer);
  }, [alertMessage, onPlayWarning]);

  const expandedHeaderLabel = isOnline
    ? `ASTROLINK STATION · ${neuralProvider || 'ONNXRuntime'}`
    : isStandalone
      ? 'ON-DEVICE BROWSER ENGINE'
      : isReconnecting
        ? 'RECONNECTING TO STATION'
        : 'STATION OFFLINE';

  const showRecoveryBar = (isOffline || isReconnecting) && !recoveryDismissed;

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2.5 pointer-events-auto max-w-[96vw]">
      <div
        id="dynamic-island-capsule"
        data-connection-state={effectiveState}
        onClick={() => setExpanded(!expanded)}
        className={`group relative flex items-center justify-between cursor-pointer select-none px-4 py-2 rounded-full border spring-transition shadow-2xl ${
          isCrimson
            ? 'bg-black/95 border-red-900/50 text-red-400 hover:border-red-600/60'
            : 'instrument-panel text-[#F4F3EF] hover:border-white/20'
        } ${expanded ? 'w-[94vw] max-w-xl rounded-2xl p-5' : 'h-10 min-w-[330px] sm:min-w-[440px] max-w-xl'}`}
      >
        {!expanded ? (
          <div className="w-full flex items-center justify-between gap-3 text-xs tracking-tight">
            <div className="flex items-center gap-2">
              {isOffline ? (
                <Ban
                  aria-label="Station Offline"
                  className={`w-3.5 h-3.5 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`}
                />
              ) : (
                <span className="relative flex h-2 w-2">
                  {(isRunning || isReconnecting) && (
                    <span
                      className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                        isCrimson ? 'bg-red-500' : 'bg-[#E5A93C]'
                      }`}
                    />
                  )}
                  <span
                    className={`relative inline-flex rounded-full h-2 w-2 ${
                      isReconnecting
                        ? isCrimson
                          ? 'bg-red-500'
                          : 'bg-[#E5A93C]'
                        : isRunning
                          ? isCrimson
                            ? 'bg-red-500'
                            : 'bg-[#E5A93C]'
                          : isCrimson
                            ? 'bg-red-700'
                            : 'bg-[#38B2AC]'
                    }`}
                  />
                </span>
              )}
              <div className="flex items-baseline gap-1 font-instrument">
                <span className="text-sm font-semibold">{stackCount}</span>
                <span className="opacity-50 text-[10px]">SUBS</span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 opacity-80 font-instrument text-[11px]">
              <Clock className="w-3 h-3 opacity-50" />
              <span>{formatDuration(totalExp)}</span>
            </div>

            <div className="flex items-center gap-1 font-instrument text-[11px]">
              <Sparkles className={`w-3 h-3 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
              <span className="font-semibold">{snrGain > 0 ? `+${snrGain.toFixed(1)}` : '0.0'}</span>
              <span className="opacity-45 text-[10px]">x</span>
            </div>

            <div className="flex items-center gap-1 font-instrument text-[11px]">
              <Activity className="w-3 h-3 opacity-50" />
              <span
                className={
                  fwhm > 0 && fwhm <= 3.2
                    ? isCrimson
                      ? 'text-red-400 font-semibold'
                      : 'text-[#38B2AC] font-semibold'
                    : 'opacity-75'
                }
              >
                {fwhm > 0 ? `${fwhm.toFixed(2)}px` : '–'}
              </span>
            </div>

            {isOffline ? (
              <div
                id="dynamic-island-status"
                className={`flex items-center gap-1.5 border-l pl-3 font-instrument text-[11px] whitespace-nowrap ${
                  isCrimson ? 'border-red-900/50 text-red-400' : 'border-white/10 text-[#E5A93C]/90'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Station Offline</span>
              </div>
            ) : isReconnecting ? (
              <div
                id="dynamic-island-status"
                className={`flex items-center gap-1.5 border-l pl-3 font-instrument text-[11px] whitespace-nowrap ${
                  isCrimson ? 'border-red-900/50 text-red-400' : 'border-white/10 text-[#E5A93C]/90'
                }`}
              >
                <RefreshCw className="w-3 h-3 shrink-0 animate-spin" />
                <span>Reconnecting</span>
              </div>
            ) : (
              <div
                id="dynamic-island-status"
                className="hidden sm:flex items-center gap-1.5 border-l border-white/10 pl-3 font-instrument text-[10px] opacity-75 whitespace-nowrap"
              >
                <Cpu className="w-3 h-3" />
                <span>
                  {computeMs > 0
                    ? `${Math.round(computeMs)}ms`
                    : isStandalone
                      ? 'Browser Engine'
                      : (neuralProvider || 'ONNXRuntime').split('-')[0]}
                </span>
              </div>
            )}

            <ChevronDown className="w-3.5 h-3.5 opacity-40 group-hover:opacity-100 transition-opacity shrink-0" />
          </div>
        ) : (
          <div className="w-full flex flex-col gap-4 text-xs">
            <div className="flex items-center justify-between border-b pb-2.5 border-white/[0.08]">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex rounded-full h-2 w-2 ${
                    isLinkReady
                      ? isCrimson
                        ? 'bg-red-500'
                        : 'bg-[#38B2AC]'
                      : isCrimson
                        ? 'bg-red-400'
                        : 'bg-[#E5A93C]'
                  }`}
                />
                <span className="label-micro font-semibold">{expandedHeaderLabel}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleAudio();
                  }}
                  className="p-1 rounded-full hover:bg-white/10 transition-colors"
                  title="Toggle Tactile Audio"
                >
                  {audioEnabled ? <Volume2 className="w-3.5 h-3.5 opacity-80" /> : <VolumeX className="w-3.5 h-3.5 opacity-40" />}
                </button>
                {isStandalone ? (
                  <Cpu className="w-3.5 h-3.5 opacity-75" />
                ) : isOnline ? (
                  <Wifi className="w-3.5 h-3.5 opacity-70" />
                ) : (
                  <WifiOff className={`w-3.5 h-3.5 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-left">
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Layers className="w-3 h-3" /> Integrated
                </div>
                <div className="text-sm font-instrument font-semibold">
                  {stackCount} <span className="text-[10px] font-normal opacity-55">frames</span>
                </div>
                <div className="text-[10px] opacity-60 font-instrument">{formatDuration(totalExp)} exposure</div>
              </div>

              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Sparkles className="w-3 h-3 text-[#E5A93C]" /> SNR & Quality
                </div>
                <div className="text-sm font-instrument font-semibold text-[#E5A93C]">
                  +{snrGain.toFixed(2)}x
                </div>
                <div className="text-[10px] opacity-60 font-instrument">
                  Score {qualityScore > 0 ? `${qualityScore}/100` : '–'}
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Activity className="w-3 h-3" /> Sharpness
                </div>
                <div className="text-sm font-instrument font-semibold">
                  {fwhm > 0 ? `${fwhm.toFixed(2)} px` : 'Calibrating'}
                </div>
                <div className="text-[10px] opacity-60 font-instrument">
                  {fwhm > 0 && fwhm <= 3.2 ? 'Diffraction-tight PSF' : 'Optical monitor active'}
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Cpu className="w-3 h-3" /> Compute & RAM
                </div>
                <div className="text-sm font-instrument font-semibold">
                  {computeMs > 0 ? `${computeMs} ms` : isLinkReady ? 'Ready' : 'Offline'}
                </div>
                <div className="text-[10px] opacity-60 font-instrument">Stacker {ramMb} MB (&lt;200 MB)</div>
              </div>

              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] col-span-2">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Compass className="w-3 h-3" /> Observing Site GPS
                </div>
                <div className="text-xs font-instrument font-semibold">
                  {gpsCoords
                    ? `${gpsCoords.lat.toFixed(4)}°, ${gpsCoords.lon.toFixed(4)}°`
                    : isStandalone
                      ? 'On-Device Browser Engine'
                      : 'Offline Local Station (astrolink.local:8080)'}
                </div>
              </div>
            </div>

            <div className="text-center label-micro opacity-45">Tap capsule to collapse</div>
          </div>
        )}
      </div>

      {/* Inline Recovery Bar (non-blocking, matches approved Stitch mockup) */}
      {showRecoveryBar && (
        <div
          id="station-recovery-bar"
          role="status"
          className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-5 rounded-full border px-3.5 py-1.5 text-xs shadow-xl backdrop-blur-md ${
            isCrimson
              ? 'bg-[#0b0101]/95 border-red-800/50 text-red-300'
              : 'bg-[#16181D]/95 border-[#E5A93C]/25 text-zinc-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {isReconnecting ? (
              <RefreshCw
                className={`w-3.5 h-3.5 shrink-0 animate-spin ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`}
              />
            ) : (
              <AlertTriangle
                className={`w-3.5 h-3.5 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`}
              />
            )}
            <span className="whitespace-nowrap text-[11.5px] opacity-90">
              {isReconnecting
                ? 'Reconnecting to station link...'
                : 'Station link offline. Hardware capture paused.'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              id="recovery-retry-link-btn"
              type="button"
              onClick={onRetryLink}
              disabled={isReconnecting}
              className={`whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                isCrimson
                  ? 'border-red-700/60 bg-transparent text-red-300 hover:bg-red-950/60'
                  : 'border-white/15 bg-transparent text-zinc-200 hover:border-white/30 hover:bg-white/5'
              }`}
            >
              {isReconnecting ? 'Retrying...' : 'Retry Link'}
            </button>

            <button
              id="recovery-browser-engine-btn"
              type="button"
              onClick={onUseBrowserEngine}
              className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                isCrimson
                  ? 'bg-red-600 text-black hover:bg-red-500'
                  : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
              }`}
            >
              Use Browser Engine
            </button>

            <button
              type="button"
              aria-label="Dismiss recovery bar"
              onClick={() => setRecoveryDismissed(true)}
              className={`ml-0.5 rounded-full p-1 transition ${
                isCrimson ? 'text-red-500/70 hover:bg-red-950/60 hover:text-red-300' : 'text-zinc-500 hover:bg-white/5 hover:text-zinc-300'
              }`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {activeAlert && (
        <div
          className={`flex items-center gap-3 px-4 py-2 rounded-xl border text-xs shadow-xl backdrop-blur-xl ${
            isCrimson ? 'bg-black/95 border-red-800/60' : 'instrument-panel'
          }`}
        >
          <activeAlert.icon className={`w-4 h-4 shrink-0 ${activeAlert.color}`} />
          <div className="flex flex-col text-left">
            <span className={`font-semibold text-[11px] ${activeAlert.color}`}>{activeAlert.title}</span>
            <span className="text-[11px] opacity-75 line-clamp-1">{activeAlert.subtitle}</span>
          </div>
        </div>
      )}
    </div>
  );
}
