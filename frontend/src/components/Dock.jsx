import React, { useState } from 'react';
import {
  Camera,
  Compass,
  Download,
  Flame,
  ListChecks,
  Lock,
  Moon,
  Play,
  RotateCcw,
  Sliders,
  Square,
  Wand2,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

export default function Dock({
  isRunning,
  connectionState = 'online',
  onStartSequence,
  onStopSequence,
  onResetStack,
  onOpenSettings,
  onOpenExport,
  onOpenSkyMap,
  onOpenPhoneCamera,
  isCrimson,
  onToggleCrimson,
  gradingOpen,
  onToggleGrading,
  ledgerOpen,
  onToggleLedger,
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const canCapture = connectionState === 'online' || connectionState === 'standalone';
  const effectiveRunning = canCapture && isRunning;

  const handleResetTap = () => {
    soundEngine.playClick();
    if (!confirmReset) {
      setConfirmReset(true);
      setTimeout(() => setConfirmReset(false), 3200);
      return;
    }
    setConfirmReset(false);
    onResetStack();
  };

  return (
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 w-[96vw] max-w-3xl pointer-events-auto">
      <div
        className={`p-2 rounded-full border shadow-2xl flex items-center justify-between gap-1 sm:gap-1.5 spring-transition ${
          isCrimson
            ? 'bg-black/95 border-red-900/50 text-red-400'
            : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        {/* Left Controls */}
        <div className="flex items-center gap-1">
          <button
            id="dock-open-camera"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onOpenPhoneCamera();
            }}
            className="min-w-[40px] h-11 px-2.5 sm:px-3 rounded-full flex items-center justify-center gap-1.5 hover:bg-white/[0.07] transition-all active:scale-95 text-xs font-medium"
            title="Phone Camera Capture"
          >
            <Camera className="w-4 h-4 text-[#E5A93C]" />
            <span className="hidden lg:inline">Camera</span>
          </button>

          <button
            id="dock-open-skymap"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onOpenSkyMap();
            }}
            className="min-w-[40px] h-11 px-2.5 sm:px-3 rounded-full flex items-center justify-center gap-1.5 hover:bg-white/[0.07] transition-all active:scale-95 text-xs font-medium"
            title="Real-Time Sky Map"
          >
            <Compass className="w-4 h-4 text-[#38B2AC]" />
            <span className="hidden lg:inline">Sky Map</span>
          </button>

          <button
            id="dock-plan-sequence"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onOpenSettings();
            }}
            className="min-w-[40px] h-11 px-2.5 sm:px-3 rounded-full flex items-center justify-center gap-1.5 hover:bg-white/[0.07] transition-all active:scale-95 text-xs font-medium"
            title="Capture Sequence Plan"
          >
            <Sliders className="w-4 h-4" />
            <span className="hidden xl:inline">Plan</span>
          </button>

          <button
            id="dock-toggle-neural"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onToggleGrading();
            }}
            className={`min-w-[40px] h-11 px-2.5 sm:px-3 rounded-full flex items-center justify-center gap-1.5 border transition-all active:scale-95 text-xs font-medium ${
              gradingOpen
                ? isCrimson
                  ? 'bg-red-950/60 border-red-500 text-red-200'
                  : 'bg-[#E5A93C]/20 border-[#E5A93C]/50 text-[#E5A93C]'
                : 'border-transparent hover:bg-white/[0.07] opacity-85 hover:opacity-100'
            }`}
            title="Simple & Advanced Photo Editor"
          >
            <Wand2 className="w-4 h-4" />
            <span className="hidden md:inline">Editor</span>
          </button>

          <button
            id="dock-toggle-ledger"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onToggleLedger();
            }}
            className={`min-w-[40px] h-11 px-2.5 sm:px-3 rounded-full flex items-center justify-center gap-1.5 border transition-all active:scale-95 text-xs font-medium ${
              ledgerOpen
                ? isCrimson
                  ? 'bg-red-950/60 border-red-500 text-red-200'
                  : 'bg-[#38B2AC]/20 border-[#38B2AC]/50 text-[#38B2AC]'
                : 'border-transparent hover:bg-white/[0.07] opacity-85 hover:opacity-100'
            }`}
            title="Subframe Quality Ledger"
          >
            <ListChecks className="w-4 h-4" />
            <span className="hidden xl:inline">Ledger</span>
          </button>
        </div>

        {/* Center Hero Capture Trigger */}
        <div className="flex items-center px-1">
          {effectiveRunning ? (
            <button
              id="dock-stop-sequence"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onStopSequence();
              }}
              className={`h-11 px-4 sm:px-5 rounded-full flex items-center justify-center gap-2 font-semibold text-xs tracking-[0.12em] uppercase transition-all active:scale-95 ${
                isCrimson
                  ? 'bg-red-600 text-black hover:bg-red-500'
                  : 'bg-[#D93829] text-white hover:bg-[#e84838]'
              }`}
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              id="dock-start-sequence"
              type="button"
              disabled={!canCapture}
              aria-disabled={!canCapture}
              title={
                canCapture
                  ? connectionState === 'standalone'
                    ? 'Open Browser Engine Camera Capture'
                    : 'Start Hardware Capture Sequence'
                  : 'Station offline — retry link or switch to Browser Engine to capture'
              }
              onClick={() => {
                if (!canCapture) return;
                soundEngine.playClick();
                onStartSequence();
              }}
              className={`h-11 px-4 sm:px-5 rounded-full flex items-center justify-center gap-2 font-semibold text-xs tracking-[0.12em] uppercase transition-all ${
                !canCapture
                  ? isCrimson
                    ? 'cursor-not-allowed border border-red-900/40 bg-red-950/30 text-red-900'
                    : 'cursor-not-allowed border border-white/10 bg-[#1E2025] text-zinc-500'
                  : isCrimson
                    ? 'bg-red-600 text-black hover:bg-red-500 active:scale-95'
                    : 'bg-[#E5A93C] text-black hover:bg-[#efc064] active:scale-95'
              }`}
            >
              {canCapture ? (
                <Play className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>Capture</span>
            </button>
          )}
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1">
          <button
            id="dock-reset-stack"
            type="button"
            onClick={handleResetTap}
            className={`min-w-[40px] h-11 px-2.5 rounded-full flex items-center justify-center gap-1 transition-all active:scale-95 border ${
              confirmReset
                ? 'bg-[#D93829]/25 border-[#D93829] text-[#fca5a5]'
                : 'border-transparent hover:bg-white/[0.07] opacity-75 hover:opacity-100'
            }`}
            title={confirmReset ? 'Tap again to confirm stack reset' : 'Reset Master Stack'}
          >
            <RotateCcw className="w-4 h-4" />
            {confirmReset && <span className="font-instrument text-[10px]">RESET?</span>}
          </button>

          <button
            id="dock-open-export"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onOpenExport();
            }}
            className="min-w-[40px] h-11 px-3 rounded-full flex items-center justify-center gap-1.5 border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] transition-all active:scale-95 text-xs font-medium"
            title="Export Master Stack (TIFF / FITS / PNG / JPEG)"
          >
            <Download className="w-4 h-4" />
            <span className="hidden md:inline">Export</span>
          </button>

          <button
            id="dock-toggle-crimson"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onToggleCrimson();
            }}
            className={`min-w-[40px] h-11 px-2.5 rounded-full flex items-center justify-center transition-all active:scale-95 border ${
              isCrimson
                ? 'bg-red-600 text-black border-red-500'
                : 'border-transparent hover:bg-white/[0.07] opacity-75 hover:opacity-100'
            }`}
            title="Toggle 656nm Crimson Night Vision"
          >
            {isCrimson ? <Flame className="w-4 h-4 fill-current" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
