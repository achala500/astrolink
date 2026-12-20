import React from 'react';
import {
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Crosshair,
} from 'lucide-react';

export default function CanvasControlBar({
  idPrefix = 'canvas',
  ariaLabel = 'Canvas navigation controls',
  onPanUp,
  onPanDown,
  onPanLeft,
  onPanRight,
  onZoomIn,
  onZoomOut,
  onReset,
  onInspect,
  inspectLabel = 'Inspect centered target',
  inspectDisabled = false,
  statusText = '',
  isCrimson = false,
  className = '',
}) {
  const focusClass = isCrimson
    ? 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-1 focus-visible:ring-offset-black'
    : 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E5A93C] focus-visible:ring-offset-1 focus-visible:ring-offset-black';

  const btnBase = `h-7 w-7 rounded-lg border flex items-center justify-center transition-all active:scale-90 disabled:opacity-35 ${
    isCrimson
      ? 'bg-black/90 border-red-900/50 text-red-400 hover:border-red-500/70'
      : 'bg-white/[0.04] border-white/15 text-[#F4F3EF] hover:border-white/35 hover:bg-white/[0.09]'
  } ${focusClass}`;

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`instrument-panel rounded-2xl px-2 py-1.5 flex items-center gap-1 shadow-xl ${className}`}
    >
      <button
        id={`${idPrefix}-pan-left`}
        type="button"
        onClick={onPanLeft}
        className={btnBase}
        aria-label="Pan left"
        title="Pan left (ArrowLeft)"
      >
        <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      <button
        id={`${idPrefix}-pan-up`}
        type="button"
        onClick={onPanUp}
        className={btnBase}
        aria-label="Pan up"
        title="Pan up (ArrowUp)"
      >
        <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      <button
        id={`${idPrefix}-pan-down`}
        type="button"
        onClick={onPanDown}
        className={btnBase}
        aria-label="Pan down"
        title="Pan down (ArrowDown)"
      >
        <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      <button
        id={`${idPrefix}-pan-right`}
        type="button"
        onClick={onPanRight}
        className={btnBase}
        aria-label="Pan right"
        title="Pan right (ArrowRight)"
      >
        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
      </button>

      <span className="w-px h-4 bg-white/15 mx-0.5" aria-hidden="true" />

      <button
        id={`${idPrefix}-zoom-out`}
        type="button"
        onClick={onZoomOut}
        className={btnBase}
        aria-label="Zoom out"
        title="Zoom out (-)"
      >
        <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      <button
        id={`${idPrefix}-zoom-in`}
        type="button"
        onClick={onZoomIn}
        className={btnBase}
        aria-label="Zoom in"
        title="Zoom in (+)"
      >
        <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      <button
        id={`${idPrefix}-reset-view`}
        type="button"
        onClick={onReset}
        className={btnBase}
        aria-label="Reset view"
        title="Reset view (0)"
      >
        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
      </button>

      {onInspect && (
        <>
          <span className="w-px h-4 bg-white/15 mx-0.5" aria-hidden="true" />
          <button
            id={`${idPrefix}-inspect-center`}
            type="button"
            onClick={onInspect}
            disabled={inspectDisabled}
            className={btnBase}
            aria-label={inspectLabel}
            title={`${inspectLabel} (Enter)`}
          >
            <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </>
      )}

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusText}
      </div>
    </div>
  );
}
