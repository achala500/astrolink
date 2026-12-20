import React from 'react';
import {
  X,
  Camera,
  Timer,
  Layers,
  ShieldCheck,
  Play,
  Square,
  Zap,
  CheckCircle2,
  Target,
  Sparkles,
  Flame,
  AlertTriangle,
  Cpu,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

export default function SessionSheet({
  isOpen,
  onClose,
  isCrimson,
  connectionState = 'online',
  exposureSeconds,
  setExposureSeconds,
  frameCount,
  setFrameCount,
  delaySeconds,
  setDelaySeconds,
  iso,
  setIso,
  bulbMode,
  setBulbMode,
  isRunning,
  onStartSequence,
  onStopSequence,
}) {
  if (!isOpen) return null;

  const isOnline = connectionState === 'online';
  const isStandalone = connectionState === 'standalone';
  const isReconnecting = connectionState === 'reconnecting';
  const canStart = isOnline || isStandalone;
  const effectiveRunning = canStart && isRunning;

  const PRESETS = [5, 10, 15, 20, 30, 60, 120];
  const ISO_OPTIONS = ['Auto', '400', '800', '1600', '3200', '6400', '12800'];

  const applyGoalPreset = (goal) => {
    soundEngine.playClick();
    if (goal === 'quick') {
      setExposureSeconds(20);
      setBulbMode(false);
      setFrameCount(45);
      setDelaySeconds(2.0);
    } else if (goal === 'deep') {
      setExposureSeconds(30);
      setBulbMode(false);
      setFrameCount(120);
      setDelaySeconds(2.0);
    } else if (goal === 'all_night') {
      setExposureSeconds(60);
      setBulbMode(false);
      setFrameCount(300);
      setDelaySeconds(3.0);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 pointer-events-auto">
      <div
        onClick={onClose}
        className="absolute inset-0 bg-black/80 backdrop-blur-md transition-opacity"
      />

      <div
        className={`relative z-10 w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl border border-b-0 sm:border-b shadow-2xl p-6 flex flex-col gap-5 ${
          isCrimson
            ? 'bg-black/95 border-red-900/50 text-red-400'
            : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        <div className="w-10 h-1 rounded-full mx-auto opacity-25 bg-current sm:hidden" />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-xl ${isCrimson ? 'bg-red-950/40 text-red-400' : 'bg-white/[0.06] text-[#E5A93C]'}`}>
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Capture Configurator</h2>
              <p className="font-instrument text-[10px] opacity-55">USB PTP Intervalometer & Hot-Folder Trigger</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          id="session-engine-status"
          className={`p-3 rounded-xl border flex items-center justify-between text-xs ${
            isOnline
              ? 'border-white/[0.08] bg-white/[0.02]'
              : isStandalone
                ? 'border-white/[0.08] bg-white/[0.02]'
                : isCrimson
                  ? 'border-red-800/50 bg-red-950/20'
                  : 'border-[#E5A93C]/30 bg-[#E5A93C]/[0.06]'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {isOnline ? (
              <CheckCircle2 className={`w-4 h-4 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}`} />
            ) : isStandalone ? (
              <Cpu className={`w-4 h-4 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}`} />
            ) : isReconnecting ? (
              <RefreshCw className={`w-4 h-4 shrink-0 animate-spin ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
            ) : (
              <AlertTriangle className={`w-4 h-4 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
            )}
            <div>
              <span className="font-medium">
                {isOnline
                  ? 'Direct RAM Tethering Engine Armed'
                  : isStandalone
                    ? 'On-Device Browser Engine Ready'
                    : isReconnecting
                      ? 'Reconnecting to Station Tethering Engine'
                      : 'Station Offline — Hardware Capture Unavailable'}
              </span>
              <span className="opacity-55 block font-instrument text-[10px]">
                {isOnline
                  ? 'libgphoto2 PTP + Hot-Folder Fallback'
                  : isStandalone
                    ? 'Phone Camera Capture & Local Subframe Stacker'
                    : 'Reconnect to station backend or switch to Browser Engine'}
              </span>
            </div>
          </div>
          <span
            className={`label-micro font-semibold ${
              isOnline || isStandalone
                ? isCrimson
                  ? 'text-red-400'
                  : 'text-[#38B2AC]'
                : isCrimson
                  ? 'text-red-400'
                  : 'text-[#E5A93C]'
            }`}
          >
            {isOnline ? 'ONLINE' : isStandalone ? 'BROWSER' : isReconnecting ? 'RETRYING' : 'OFFLINE'}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <label className="label-micro opacity-60 flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5" /> Session Presets
          </label>
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'quick', label: 'Quick Stack', sub: '15m · 45 subs', icon: Sparkles },
              { id: 'deep', label: 'Deep Target', sub: '1h · 120 subs', icon: Target },
              { id: 'all_night', label: 'All Night', sub: '5h · 300 subs', icon: Flame },
            ].map((p) => {
              const Icon = p.icon;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyGoalPreset(p.id)}
                  className="p-2.5 rounded-xl border border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.06] text-left flex flex-col gap-0.5 transition-all active:scale-95"
                >
                  <span className="font-medium text-xs flex items-center gap-1.5">
                    <Icon className={`w-3 h-3 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
                    {p.label}
                  </span>
                  <span className="font-instrument text-[10px] opacity-55">{p.sub}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between font-instrument text-xs">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Timer className="w-3.5 h-3.5" /> Exposure Length
            </span>
            <span className="font-semibold">{bulbMode ? 'BULB' : `${exposureSeconds}s`}</span>
          </div>

          <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
            {PRESETS.map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => {
                  setExposureSeconds(sec);
                  setBulbMode(false);
                  soundEngine.playClick();
                }}
                className={`h-10 rounded-xl font-instrument text-xs border transition-all active:scale-95 ${
                  !bulbMode && exposureSeconds === sec
                    ? isCrimson
                      ? 'bg-red-600 text-black border-red-500 font-semibold'
                      : 'bg-[#E5A93C] text-black border-[#E5A93C] font-semibold'
                    : 'bg-white/[0.02] border-white/[0.08] opacity-75 hover:opacity-100'
                }`}
              >
                {sec}s
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setBulbMode(true);
                soundEngine.playClick();
              }}
              className={`h-10 rounded-xl font-instrument text-xs border transition-all active:scale-95 ${
                bulbMode
                  ? isCrimson
                    ? 'bg-red-600 text-black border-red-500 font-semibold'
                    : 'bg-[#E5A93C] text-black border-[#E5A93C] font-semibold'
                  : 'bg-white/[0.02] border-white/[0.08] opacity-75 hover:opacity-100'
              }`}
            >
              BULB
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between font-instrument text-xs">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5" /> Sensor ISO Gain
            </span>
            <span className="font-semibold">ISO {iso}</span>
          </div>
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
            {ISO_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => {
                  setIso(opt);
                  soundEngine.playClick();
                }}
                className={`h-9 rounded-xl font-instrument text-xs border transition-all active:scale-95 ${
                  iso === opt
                    ? isCrimson
                      ? 'bg-red-600 text-black border-red-500 font-semibold'
                      : 'bg-[#F4F3EF] text-black border-white font-semibold'
                    : 'bg-white/[0.02] border-white/[0.08] opacity-75 hover:opacity-100'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between font-instrument text-xs">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" /> Total Sub-Exposures
            </span>
            <span className="font-semibold">{frameCount} frames</span>
          </div>
          <input
            type="range"
            min="1"
            max="300"
            value={frameCount}
            onChange={(e) => setFrameCount(Number(e.target.value))}
            className="precision-slider"
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between font-instrument text-xs">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5" /> Sensor Cooldown Settle
            </span>
            <span className="font-semibold">{delaySeconds.toFixed(1)}s</span>
          </div>
          <input
            type="range"
            min="2.0"
            max="15.0"
            step="0.5"
            value={delaySeconds}
            onChange={(e) => setDelaySeconds(Number(e.target.value))}
            className="precision-slider"
          />
        </div>

        <div className="pt-2">
          {effectiveRunning ? (
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onStopSequence();
                onClose();
              }}
              className="w-full h-12 rounded-full flex items-center justify-center gap-2 font-semibold text-xs tracking-[0.12em] uppercase bg-[#D93829] text-white hover:bg-[#e84838] active:scale-98"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Abort Active Run</span>
            </button>
          ) : (
            <button
              id="session-deploy-sequence"
              type="button"
              disabled={!canStart}
              aria-disabled={!canStart}
              onClick={() => {
                if (!canStart) return;
                soundEngine.playClick();
                onStartSequence();
                onClose();
              }}
              className={`w-full h-12 rounded-full flex items-center justify-center gap-2 font-semibold text-xs tracking-[0.12em] uppercase ${
                !canStart
                  ? isCrimson
                    ? 'cursor-not-allowed border border-red-900/40 bg-red-950/30 text-red-900'
                    : 'cursor-not-allowed border border-white/10 bg-[#1E2025] text-zinc-500'
                  : isCrimson
                    ? 'bg-red-600 text-black hover:bg-red-500 active:scale-98'
                    : 'bg-[#E5A93C] text-black hover:bg-[#efc064] active:scale-98'
              }`}
            >
              {canStart ? <Play className="w-3.5 h-3.5 fill-current" /> : <Lock className="w-3.5 h-3.5" />}
              <span>
                {canStart
                  ? isStandalone
                    ? 'Open Browser Engine Capture'
                    : `Deploy Sequence (${frameCount} × ${exposureSeconds}s)`
                  : 'Station Offline — Capture Disabled'}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
