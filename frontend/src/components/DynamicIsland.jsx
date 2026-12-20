import React, { useState, useEffect } from 'react';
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
} from 'lucide-react';

export default function DynamicIsland({
  telemetry,
  isConnected,
  isCrimson,
  audioEnabled,
  onToggleAudio,
  gpsCoords,
  onPlayWarning,
}) {
  const [expanded, setExpanded] = useState(false);
  const [dismissedMsg, setDismissedMsg] = useState(null);

  const stackCount = telemetry?.stackCount ?? 0;
  const totalExp = telemetry?.totalExp ?? 0;
  const fwhm = telemetry?.fwhm ?? 0;
  const snrGain = telemetry?.snrGain ?? 0;
  const qualityScore = telemetry?.qualityScore ?? 0;
  const neuralProvider = telemetry?.neuralProvider ?? 'ONNXRuntime';
  const computeMs = telemetry?.computeMs ?? 0;
  const ramMb = telemetry?.ramMb ?? 0;
  const alertMessage = telemetry?.alertMessage ?? null;
  const isRunning = telemetry?.intervalometerRunning ?? false;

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

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center pointer-events-auto">
      <div
        className={`group relative flex flex-col justify-between select-none border spring-transition shadow-2xl ${
          isCrimson
            ? 'bg-black/95 border-red-900/50 text-red-400 hover:border-red-600/60'
            : 'instrument-panel text-[#F4F3EF] hover:border-white/20'
        } ${expanded ? 'w-[94vw] max-w-xl rounded-2xl p-5' : 'h-10 min-w-[330px] sm:min-w-[440px] max-w-xl rounded-full'}`}
      >
        <div
          className={`w-full flex items-center justify-between ${
            expanded ? 'border-b pb-2.5 border-white/[0.08]' : 'h-full'
          }`}
        >
          <button
            id="dynamic-island-capsule"
            type="button"
            aria-expanded={expanded}
            aria-controls="dynamic-island-details"
            onClick={() => setExpanded((prev) => !prev)}
            className={`w-full flex items-center justify-between gap-3 text-xs tracking-tight text-left cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 ${
              isCrimson
                ? 'focus-visible:ring-red-500'
                : 'focus-visible:ring-[#E5A93C]'
            } ${expanded ? 'rounded-lg pr-2 py-0.5' : 'h-full px-4 py-2 rounded-full'}`}
          >
            <span className="sr-only">
              {expanded ? 'Collapse station telemetry capsule: ' : 'Expand station telemetry capsule: '}
            </span>
            {!expanded ? (
              <>
                <span className="flex items-center gap-2">
                  <span className="relative flex h-2 w-2" aria-hidden="true">
                    {isRunning && (
                      <span
                        className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                          isCrimson ? 'bg-red-500' : 'bg-[#E5A93C]'
                        }`}
                      />
                    )}
                    <span
                      className={`relative inline-flex rounded-full h-2 w-2 ${
                        !isConnected
                          ? 'bg-amber-500'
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
                  <span className="flex items-baseline gap-1 font-instrument">
                    <span className="text-sm font-semibold">{stackCount}</span>
                    <span className="opacity-50 text-[10px]">SUBS</span>
                  </span>
                </span>

                <span className="flex items-center gap-1.5 opacity-80 font-instrument text-[11px]">
                  <Clock className="w-3 h-3 opacity-50" aria-hidden="true" />
                  <span>{formatDuration(totalExp)}</span>
                </span>

                <span className="flex items-center gap-1 font-instrument text-[11px]">
                  <Sparkles
                    className={`w-3 h-3 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`}
                    aria-hidden="true"
                  />
                  <span className="font-semibold">{snrGain > 0 ? `+${snrGain.toFixed(1)}` : '0.0'}</span>
                  <span className="opacity-45 text-[10px]">x</span>
                </span>

                <span className="flex items-center gap-1 font-instrument text-[11px]">
                  <Activity className="w-3 h-3 opacity-50" aria-hidden="true" />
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
                </span>

                <span className="hidden sm:flex items-center gap-1 font-instrument text-[10px] opacity-60">
                  <Cpu className="w-3 h-3" aria-hidden="true" />
                  <span>{computeMs > 0 ? `${Math.round(computeMs)}ms` : neuralProvider.split('-')[0]}</span>
                </span>

                <ChevronDown
                  className="w-3.5 h-3.5 opacity-40 group-hover:opacity-100 transition-opacity"
                  aria-hidden="true"
                />
              </>
            ) : (
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`inline-flex rounded-full h-2 w-2 ${
                    isConnected ? (isCrimson ? 'bg-red-500' : 'bg-[#38B2AC]') : 'bg-amber-400'
                  }`}
                />
                <span className="label-micro font-semibold">
                  {isConnected ? `ASTROLINK STATION · ${neuralProvider}` : 'RECONNECTING TO STATION'}
                </span>
              </span>
            )}
          </button>

          {expanded && (
            <div className="flex items-center gap-2.5 shrink-0 ml-2">
              <button
                type="button"
                onClick={onToggleAudio}
                aria-label={audioEnabled ? 'Mute tactile audio' : 'Enable tactile audio'}
                aria-pressed={audioEnabled}
                className={`p-1 rounded-full hover:bg-white/10 transition-colors focus-visible:outline-none focus-visible:ring-2 ${
                  isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                }`}
                title="Toggle Tactile Audio"
              >
                {audioEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 opacity-80" aria-hidden="true" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 opacity-40" aria-hidden="true" />
                )}
              </button>
              {isConnected ? (
                <Wifi className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
              )}
            </div>
          )}
        </div>

        {expanded && (
          <div id="dynamic-island-details" className="w-full flex flex-col gap-4 text-xs mt-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-left">
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Layers className="w-3 h-3" aria-hidden="true" /> Integrated
                </div>
                <div className="text-sm font-instrument font-semibold">
                  {stackCount} <span className="text-[10px] font-normal opacity-55">frames</span>
                </div>
                <div className="text-[10px] opacity-60 font-instrument">{formatDuration(totalExp)} exposure</div>
              </div>

              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07]">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Sparkles className="w-3 h-3 text-[#E5A93C]" aria-hidden="true" /> SNR & Quality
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
                  <Activity className="w-3 h-3" aria-hidden="true" /> Sharpness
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
                  <Cpu className="w-3 h-3" aria-hidden="true" /> Compute & RAM
                </div>
                <div className="text-sm font-instrument font-semibold">
                  {computeMs > 0 ? `${computeMs} ms` : 'Ready'}
                </div>
                <div className="text-[10px] opacity-60 font-instrument">Stacker {ramMb} MB (&lt;200 MB)</div>
              </div>

              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] col-span-2">
                <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
                  <Compass className="w-3 h-3" aria-hidden="true" /> Observing Site GPS
                </div>
                <div className="text-xs font-instrument font-semibold">
                  {gpsCoords
                    ? `${gpsCoords.lat.toFixed(4)}°, ${gpsCoords.lon.toFixed(4)}°`
                    : 'Offline Local Station (astrolink.local:8080)'}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setExpanded(false)}
              className={`mx-auto px-3 py-1 rounded-full label-micro opacity-55 hover:opacity-100 transition-opacity focus-visible:outline-none focus-visible:ring-2 ${
                isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
              }`}
            >
              Collapse capsule
            </button>
          </div>
        )}
      </div>

      {activeAlert && (
        <div
          className={`mt-2 flex items-center gap-3 px-4 py-2 rounded-xl border text-xs shadow-xl backdrop-blur-xl ${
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
