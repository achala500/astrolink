import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import { soundEngine } from '../utils/audio';

const MIN_GAP = 0.01;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function sanitizeHandles(black, midtone, white) {
  const b = clamp(Number.isFinite(black) ? black : 0.0, 0.0, 0.96);
  const w = clamp(Number.isFinite(white) ? white : 1.0, b + MIN_GAP * 2, 1.0);
  const m = clamp(Number.isFinite(midtone) ? midtone : 0.5, b + MIN_GAP, w - MIN_GAP);
  return {
    black: Number(b.toFixed(4)),
    midtone: Number(m.toFixed(4)),
    white: Number(w.toFixed(4)),
  };
}

function buildAreaPath(bins, width, height) {
  if (!Array.isArray(bins) || bins.length === 0) return '';
  const step = width / Math.max(1, bins.length - 1);
  const usableH = height - 4;
  const pts = bins.map((v, i) => {
    const val = clamp(Number(v) || 0, 0, 100);
    const x = (i * step).toFixed(1);
    const y = (height - (val / 100) * usableH).toFixed(1);
    return `${x},${y}`;
  });
  return `M0,${height} L${pts.join(' L')} L${width},${height} Z`;
}

export default function LiveHistogram({
  histogram,
  renderSettings,
  isCrimson = false,
  onUpdateSettings,
  variant = 'docked', // 'docked' | 'panel'
}) {
  const [scaleMode, setScaleMode] = useState('log'); // 'log' | 'linear'
  const [collapsed, setCollapsed] = useState(false);
  const [activeHandle, setActiveHandle] = useState(null); // 'black' | 'midtone' | 'white' | null
  const [dragHandles, setDragHandles] = useState(null);

  const trackRef = useRef(null);
  const debounceRef = useRef(null);
  const dragHandlesRef = useRef(null);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const histAuto = renderSettings?.histAuto !== false;
  const mtfLinked = renderSettings?.mtfLinked !== false;
  const stretchMode = String(renderSettings?.stretchMode || 'asinh').toLowerCase();
  const isMtf = stretchMode === 'mtf';

  const autoBlack = histogram?.autoLevels?.black;
  const autoMidtone = histogram?.autoLevels?.midtone;
  const autoWhite = histogram?.autoLevels?.white;
  const hasAutoLevels =
    autoBlack !== undefined && autoMidtone !== undefined && autoWhite !== undefined;

  const derivedHandles = useMemo(() => {
    if (histAuto && hasAutoLevels) {
      return sanitizeHandles(autoBlack, autoMidtone, autoWhite);
    }
    return sanitizeHandles(
      renderSettings?.histBlack ?? 0.0,
      renderSettings?.histMidtone ?? 0.5,
      renderSettings?.histWhite ?? 1.0
    );
  }, [
    histAuto,
    hasAutoLevels,
    autoBlack,
    autoMidtone,
    autoWhite,
    renderSettings?.histBlack,
    renderSettings?.histMidtone,
    renderSettings?.histWhite,
  ]);

  const handles = dragHandles || derivedHandles;

  const activeBins = useMemo(() => {
    if (!histogram) return { r: [], g: [], b: [] };
    if (scaleMode === 'linear' && histogram.linear?.r?.length) {
      return histogram.linear;
    }
    if (scaleMode === 'log' && histogram.log?.r?.length) {
      return histogram.log;
    }
    return {
      r: histogram.r || [],
      g: histogram.g || [],
      b: histogram.b || [],
    };
  }, [histogram, scaleMode]);

  const binCount = activeBins.r?.length || histogram?.bins || 256;
  const hasBins = (activeBins.r?.length || 0) > 0;

  const svgWidth = variant === 'docked' ? 600 : 280;
  const svgHeight = variant === 'docked' ? 54 : 60;

  const pathR = useMemo(() => buildAreaPath(activeBins.r, svgWidth, svgHeight), [activeBins.r, svgWidth, svgHeight]);
  const pathG = useMemo(() => buildAreaPath(activeBins.g, svgWidth, svgHeight), [activeBins.g, svgWidth, svgHeight]);
  const pathB = useMemo(() => buildAreaPath(activeBins.b, svgWidth, svgHeight), [activeBins.b, svgWidth, svgHeight]);

  const dispatchPatch = (patch, immediate = false) => {
    if (!onUpdateSettings) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (immediate) {
      onUpdateSettings(patch);
    } else {
      debounceRef.current = setTimeout(() => {
        onUpdateSettings(patch);
      }, 85);
    }
  };

  const computeNextHandles = (handleName, rawNorm, base) => {
    const x = clamp(rawNorm, 0, 1);
    if (handleName === 'black') {
      const nextBlack = clamp(x, 0, base.midtone - MIN_GAP);
      return sanitizeHandles(nextBlack, base.midtone, base.white);
    }
    if (handleName === 'white') {
      const nextWhite = clamp(x, base.midtone + MIN_GAP, 1);
      return sanitizeHandles(base.black, base.midtone, nextWhite);
    }
    const nextMid = clamp(x, base.black + MIN_GAP, base.white - MIN_GAP);
    return sanitizeHandles(base.black, nextMid, base.white);
  };

  const clientXToNorm = (clientX) => {
    const el = trackRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    return clamp((clientX - rect.left) / rect.width, 0, 1);
  };

  const handlePointerDownHandle = (handleName) => (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.currentTarget.setPointerCapture) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture unavailable in synthetic tests
      }
    }
    setActiveHandle(handleName);
    dragHandlesRef.current = handles;
    setDragHandles(handles);
  };

  const handlePointerMoveHandle = (handleName) => (e) => {
    if (activeHandle !== handleName) return;
    e.stopPropagation();
    const norm = clientXToNorm(e.clientX);
    if (norm === null) return;
    const base = dragHandlesRef.current || handles;
    const next = computeNextHandles(handleName, norm, base);
    dragHandlesRef.current = next;
    setDragHandles(next);
    dispatchPatch(
      {
        histBlack: next.black,
        histMidtone: next.midtone,
        histWhite: next.white,
        histAuto: false,
        revealDeepSky: true,
      },
      false
    );
  };

  const handlePointerUpHandle = (handleName) => (e) => {
    if (activeHandle !== handleName) return;
    e.stopPropagation();
    if (e.currentTarget.releasePointerCapture) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    const finalHandles = dragHandlesRef.current || handles;
    setActiveHandle(null);
    setDragHandles(null);
    dragHandlesRef.current = null;
    dispatchPatch(
      {
        histBlack: finalHandles.black,
        histMidtone: finalHandles.midtone,
        histWhite: finalHandles.white,
        histAuto: false,
        revealDeepSky: true,
      },
      true
    );
  };

  const handleTrackPointerDown = (e) => {
    e.stopPropagation();
    const norm = clientXToNorm(e.clientX);
    if (norm === null) return;
    const dists = [
      { key: 'black', d: Math.abs(norm - handles.black) },
      { key: 'midtone', d: Math.abs(norm - handles.midtone) },
      { key: 'white', d: Math.abs(norm - handles.white) },
    ].sort((a, b) => a.d - b.d);
    const nearest = dists[0].key;
    const next = computeNextHandles(nearest, norm, handles);
    setDragHandles(null);
    dispatchPatch(
      {
        histBlack: next.black,
        histMidtone: next.midtone,
        histWhite: next.white,
        histAuto: false,
        revealDeepSky: true,
      },
      true
    );
  };

  const handleKeyDownHandle = (handleName) => (e) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = -step;
    else if (e.key === 'ArrowRight') delta = step;
    else return;
    e.preventDefault();
    e.stopPropagation();
    const currentVal = handles[handleName];
    const next = computeNextHandles(handleName, currentVal + delta, handles);
    dispatchPatch(
      {
        histBlack: next.black,
        histMidtone: next.midtone,
        histWhite: next.white,
        histAuto: false,
        revealDeepSky: true,
      },
      true
    );
  };

  const handleAutoClick = (e) => {
    e.stopPropagation();
    soundEngine.playClick();
    setDragHandles(null);
    const autoLv = histogram?.autoLevels
      ? sanitizeHandles(histogram.autoLevels.black, histogram.autoLevels.midtone, histogram.autoLevels.white)
      : { black: 0.0, midtone: 0.5, white: 1.0 };
    dispatchPatch(
      {
        histAuto: true,
        histBlack: autoLv.black,
        histMidtone: autoLv.midtone,
        histWhite: autoLv.white,
        revealDeepSky: true,
      },
      true
    );
  };

  const handleResetClick = (e) => {
    e.stopPropagation();
    soundEngine.playClick();
    setDragHandles(null);
    dispatchPatch(
      {
        histBlack: 0.0,
        histMidtone: 0.5,
        histWhite: 1.0,
        histAuto: false,
        revealDeepSky: true,
      },
      true
    );
  };

  const handleToggleLinked = (e) => {
    e.stopPropagation();
    soundEngine.playClick();
    dispatchPatch({ mtfLinked: !mtfLinked }, true);
  };

  const handleToggleMtf = (e) => {
    e.stopPropagation();
    soundEngine.playClick();
    dispatchPatch(
      {
        stretchMode: isMtf ? 'asinh' : 'mtf',
        revealDeepSky: true,
      },
      true
    );
  };

  const pct = (v) => `${Math.round(v * 100)}%`;
  const blackX = (handles.black * svgWidth).toFixed(1);
  const midX = (handles.midtone * svgWidth).toFixed(1);
  const whiteX = (handles.white * svgWidth).toFixed(1);

  const isDocked = variant === 'docked';

  const containerClass = isDocked
    ? `fixed bottom-[88px] left-1/2 -translate-x-1/2 z-30 w-[min(92vw,600px)] rounded-xl border shadow-2xl overflow-hidden pointer-events-auto transition-all duration-200 ${
        isCrimson
          ? 'bg-black border-red-900/60 text-[#ef4444]'
          : 'bg-black/95 border-white/10 text-[#F4F3EF] backdrop-blur-xl'
      }`
    : `rounded-xl border overflow-hidden ${
        isCrimson
          ? 'bg-black border-red-900/60 text-[#ef4444]'
          : 'bg-black border-white/[0.08] text-[#F4F3EF]'
      }`;

  const btnActive = isCrimson
    ? 'bg-[#ef4444] text-black border-[#ef4444] font-semibold'
    : 'bg-[#E5A93C] text-black border-[#E5A93C] font-semibold';

  const linkedActiveClass = isCrimson
    ? 'bg-red-950/80 text-[#ef4444] border-[#ef4444]/60'
    : 'bg-[#38B2AC]/15 text-[#38B2AC] border-[#38B2AC]/40';

  const mutedBtnClass = isCrimson
    ? 'bg-black text-red-400/75 border-red-900/50 hover:text-[#ef4444]'
    : 'bg-black/60 text-[#8c9099] border-white/10 hover:text-[#F4F3EF]';

  const segActiveClass = isCrimson
    ? 'bg-red-950 text-[#ef4444] font-semibold'
    : 'bg-white/15 text-[#F4F3EF] font-semibold';

  const segIdleClass = isCrimson
    ? 'text-red-500/60 hover:text-[#ef4444]'
    : 'text-[#8c9099] hover:text-[#F4F3EF]';

  return (
    <section
      id={isDocked ? 'live-histogram-dock' : 'editor-live-histogram'}
      aria-label="Live RGB Histogram"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      className={containerClass}
    >
      {/* Compact Header */}
      <div
        className={`h-8 px-2.5 sm:px-3 flex items-center justify-between gap-1.5 border-b ${
          isCrimson ? 'border-red-900/40 bg-black' : 'border-white/[0.08] bg-black'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-instrument text-[11px] font-medium truncate">
            {isDocked ? 'Live Histogram' : 'Histogram'}
          </span>
          <span
            className={`font-instrument text-[10px] tabular-nums ${
              isCrimson ? 'text-red-500/70' : 'text-[#8c9099]'
            }`}
          >
            {binCount}-bin
          </span>
        </div>

        <div className="flex items-center gap-1 flex-shrink-0">
          {/* Log / Lin Segmented Toggle */}
          <div
            className={`flex items-center rounded-md p-0.5 border ${
              isCrimson ? 'bg-black border-red-900/50' : 'bg-black border-white/10'
            }`}
          >
            <button
              id={isDocked ? 'hist-scale-log' : 'editor-hist-scale-log'}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                soundEngine.playClick();
                setScaleMode('log');
              }}
              className={`px-1.5 py-0.5 rounded font-instrument text-[10px] leading-none transition-colors ${
                scaleMode === 'log' ? segActiveClass : segIdleClass
              }`}
              title="Logarithmic Vertical Scale"
            >
              Log
            </button>
            <button
              id={isDocked ? 'hist-scale-lin' : 'editor-hist-scale-lin'}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                soundEngine.playClick();
                setScaleMode('linear');
              }}
              className={`px-1.5 py-0.5 rounded font-instrument text-[10px] leading-none transition-colors ${
                scaleMode === 'linear' ? segActiveClass : segIdleClass
              }`}
              title="Linear Vertical Scale"
            >
              Lin
            </button>
          </div>

          {/* Linked RGB Toggle */}
          <button
            id={isDocked ? 'hist-toggle-linked' : 'editor-hist-toggle-linked'}
            type="button"
            onClick={handleToggleLinked}
            className={`px-1.5 sm:px-2 py-0.5 rounded-md font-instrument text-[10px] border transition-colors ${
              mtfLinked ? linkedActiveClass : mutedBtnClass
            }`}
            title={
              mtfLinked
                ? 'Linked RGB: shared luminance MTF preserves star color'
                : 'Unlinked RGB: independent per-channel MTF neutralizes color casts'
            }
          >
            {isDocked ? (mtfLinked ? 'Linked RGB' : 'Unlinked') : mtfLinked ? 'Linked' : 'Unlnk'}
          </button>

          {/* MTF Mode Button */}
          {isDocked && (
            <button
              id="hist-toggle-mtf"
              type="button"
              onClick={handleToggleMtf}
              className={`px-1.5 sm:px-2 py-0.5 rounded-md font-instrument text-[10px] border transition-colors ${
                isMtf
                  ? isCrimson
                    ? 'bg-red-950/90 text-[#ef4444] border-[#ef4444]/70 font-semibold'
                    : 'bg-white/15 text-[#F4F3EF] border-white/30 font-semibold'
                  : mutedBtnClass
              }`}
              title={`Active transfer: ${stretchMode.toUpperCase()} (click to switch MTF / Arcsinh)`}
            >
              MTF
            </button>
          )}

          {/* Auto-Stretch Button */}
          <button
            id={isDocked ? 'hist-btn-auto' : 'editor-hist-btn-auto'}
            type="button"
            onClick={handleAutoClick}
            className={`px-2 py-0.5 rounded-md font-instrument text-[10px] border transition-all active:scale-95 ${
              histAuto ? btnActive : mutedBtnClass
            }`}
            title="Auto-Stretch (MAD/Median)"
          >
            Auto
          </button>

          {/* Reset Button */}
          <button
            id={isDocked ? 'hist-btn-reset' : 'editor-hist-btn-reset'}
            type="button"
            onClick={handleResetClick}
            className={`w-6 h-6 rounded-md flex items-center justify-center transition-colors ${
              isCrimson
                ? 'text-red-400/80 hover:text-[#ef4444] hover:bg-red-950/50'
                : 'text-[#8c9099] hover:text-[#F4F3EF] hover:bg-white/10'
            }`}
            title="Reset Histogram Handles (0% / 50% / 100%)"
            aria-label="Reset Histogram"
          >
            <RotateCcw className="w-3 h-3" />
          </button>

          {/* Collapse Toggle (docked bar only) */}
          {isDocked && (
            <button
              id="hist-btn-collapse"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                soundEngine.playClick();
                setCollapsed((v) => !v);
              }}
              className={`w-6 h-6 rounded-md flex items-center justify-center transition-colors ${
                isCrimson
                  ? 'text-red-400/80 hover:text-[#ef4444] hover:bg-red-950/50'
                  : 'text-[#8c9099] hover:text-[#F4F3EF] hover:bg-white/10'
              }`}
              title={collapsed ? 'Expand Live Histogram' : 'Collapse Live Histogram'}
              aria-label={collapsed ? 'Expand Live Histogram' : 'Collapse Live Histogram'}
            >
              {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Histogram Plot & Draggable 3-Handle Slider Track */}
      {(!isDocked || !collapsed) && (
        <div
          id={isDocked ? 'live-histogram-body' : 'editor-live-histogram-body'}
          className="relative bg-black px-3 pt-1.5 pb-2 flex flex-col gap-1.5"
        >
          {/* SVG Histogram Plot */}
          <div className="relative w-full" style={{ height: `${svgHeight}px` }}>
            {hasBins ? (
              <svg
                viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                preserveAspectRatio="none"
                className="w-full h-full block overflow-visible"
              >
                {/* Subtle Gridlines */}
                {[0.25, 0.5, 0.75].map((frac) => (
                  <line
                    key={frac}
                    x1={(svgWidth * frac).toFixed(1)}
                    x2={(svgWidth * frac).toFixed(1)}
                    y1="0"
                    y2={svgHeight}
                    stroke={isCrimson ? 'rgba(239, 68, 68, 0.14)' : 'rgba(255, 255, 255, 0.06)'}
                    strokeWidth="1"
                  />
                ))}
                <line
                  x1="0"
                  x2={svgWidth}
                  y1={(svgHeight / 2).toFixed(1)}
                  y2={(svgHeight / 2).toFixed(1)}
                  stroke={isCrimson ? 'rgba(239, 68, 68, 0.12)' : 'rgba(255, 255, 255, 0.05)'}
                  strokeWidth="1"
                />

                {/* RGB or Crimson Monochrome Area Paths */}
                {isCrimson ? (
                  <path
                    d={pathR}
                    fill="rgba(239, 68, 68, 0.28)"
                    stroke="#ef4444"
                    strokeWidth="1.25"
                  />
                ) : (
                  <>
                    <path
                      d={pathR}
                      fill="rgba(255, 107, 107, 0.28)"
                      stroke="rgba(255, 107, 107, 0.85)"
                      strokeWidth="1.2"
                    />
                    <path
                      d={pathG}
                      fill="rgba(79, 219, 200, 0.25)"
                      stroke="rgba(79, 219, 200, 0.85)"
                      strokeWidth="1.2"
                    />
                    <path
                      d={pathB}
                      fill="rgba(143, 213, 255, 0.24)"
                      stroke="rgba(143, 213, 255, 0.85)"
                      strokeWidth="1.2"
                    />
                  </>
                )}

                {/* Vertical Guide Lines: Black, Midtone, White */}
                <line
                  x1={blackX}
                  x2={blackX}
                  y1="0"
                  y2={svgHeight}
                  stroke={isCrimson ? 'rgba(239, 68, 68, 0.65)' : 'rgba(255, 255, 255, 0.45)'}
                  strokeDasharray="2 2"
                  strokeWidth="1"
                />
                <line
                  x1={midX}
                  x2={midX}
                  y1="0"
                  y2={svgHeight}
                  stroke={isCrimson ? '#ef4444' : '#E5A93C'}
                  strokeWidth="1.3"
                />
                <line
                  x1={whiteX}
                  x2={whiteX}
                  y1="0"
                  y2={svgHeight}
                  stroke={isCrimson ? 'rgba(239, 68, 68, 0.65)' : 'rgba(255, 255, 255, 0.45)'}
                  strokeDasharray="2 2"
                  strokeWidth="1"
                />
              </svg>
            ) : (
              <div
                className={`w-full h-full flex items-center justify-center font-instrument text-[10px] ${
                  isCrimson ? 'text-red-500/50' : 'text-[#8c9099]/60'
                }`}
              >
                DROP OR CAPTURE PHOTOS TO VIEW LINEAR HISTOGRAM
              </div>
            )}
          </div>

          {/* Bottom Tactile Slider Track with 3 Draggable Handles */}
          <div
            ref={trackRef}
            onPointerDown={handleTrackPointerDown}
            className="relative w-full h-5 flex items-center select-none touch-none cursor-pointer"
          >
            {/* Track Background */}
            <div
              className={`w-full h-1 rounded-full ${
                isCrimson ? 'bg-red-950/90' : 'bg-white/15'
              }`}
            />
            {/* Active Range Highlight between Black and White */}
            <div
              className={`absolute h-1 rounded-full pointer-events-none ${
                isCrimson ? 'bg-[#ef4444]/40' : 'bg-white/25'
              }`}
              style={{
                left: `${handles.black * 100}%`,
                width: `${Math.max(0, (handles.white - handles.black) * 100)}%`,
              }}
            />

            {/* Black Point Handle */}
            <div
              id={isDocked ? 'hist-handle-black' : 'editor-hist-handle-black'}
              role="slider"
              tabIndex={0}
              aria-label="Black point"
              aria-valuemin={0}
              aria-valuemax={Math.round((handles.midtone - MIN_GAP) * 100)}
              aria-valuenow={Math.round(handles.black * 100)}
              onPointerDown={handlePointerDownHandle('black')}
              onPointerMove={handlePointerMoveHandle('black')}
              onPointerUp={handlePointerUpHandle('black')}
              onPointerCancel={handlePointerUpHandle('black')}
              onKeyDown={handleKeyDownHandle('black')}
              style={{ left: `${handles.black * 100}%` }}
              className="absolute -translate-x-1/2 flex items-center gap-1 cursor-ew-resize py-1 px-0.5 focus:outline-none group"
            >
              <div
                className={`w-2.5 h-2.5 rounded-full border shadow transition-transform ${
                  activeHandle === 'black' ? 'scale-125' : 'group-hover:scale-110'
                } ${
                  isCrimson
                    ? 'bg-[#ef4444] border-black'
                    : 'bg-[#F4F3EF] border-black'
                }`}
              />
              <span
                className={`font-instrument text-[10px] tabular-nums pointer-events-none ${
                  isCrimson ? 'text-[#ef4444]' : 'text-[#8c9099]'
                }`}
              >
                {pct(handles.black)}
              </span>
            </div>

            {/* Midtone Handle */}
            <div
              id={isDocked ? 'hist-handle-midtone' : 'editor-hist-handle-midtone'}
              role="slider"
              tabIndex={0}
              aria-label="Midtone point"
              aria-valuemin={Math.round((handles.black + MIN_GAP) * 100)}
              aria-valuemax={Math.round((handles.white - MIN_GAP) * 100)}
              aria-valuenow={Math.round(handles.midtone * 100)}
              onPointerDown={handlePointerDownHandle('midtone')}
              onPointerMove={handlePointerMoveHandle('midtone')}
              onPointerUp={handlePointerUpHandle('midtone')}
              onPointerCancel={handlePointerUpHandle('midtone')}
              onKeyDown={handleKeyDownHandle('midtone')}
              style={{ left: `${handles.midtone * 100}%` }}
              className="absolute -translate-x-1/2 flex items-center gap-1 cursor-ew-resize py-1 px-0.5 focus:outline-none group z-10"
            >
              <div
                className={`w-3 h-3 rounded-full border-2 shadow transition-transform ${
                  activeHandle === 'midtone' ? 'scale-125' : 'group-hover:scale-110'
                } ${
                  isCrimson
                    ? 'bg-[#ef4444] border-black'
                    : 'bg-[#E5A93C] border-black'
                }`}
              />
              <span
                className={`font-instrument text-[10px] font-semibold tabular-nums pointer-events-none ${
                  isCrimson ? 'text-[#ef4444]' : 'text-[#E5A93C]'
                }`}
              >
                {pct(handles.midtone)}
              </span>
            </div>

            {/* White Point Handle */}
            <div
              id={isDocked ? 'hist-handle-white' : 'editor-hist-handle-white'}
              role="slider"
              tabIndex={0}
              aria-label="White point"
              aria-valuemin={Math.round((handles.midtone + MIN_GAP) * 100)}
              aria-valuemax={100}
              aria-valuenow={Math.round(handles.white * 100)}
              onPointerDown={handlePointerDownHandle('white')}
              onPointerMove={handlePointerMoveHandle('white')}
              onPointerUp={handlePointerUpHandle('white')}
              onPointerCancel={handlePointerUpHandle('white')}
              onKeyDown={handleKeyDownHandle('white')}
              style={{ left: `${handles.white * 100}%` }}
              className="absolute -translate-x-1/2 flex items-center gap-1 cursor-ew-resize py-1 px-0.5 focus:outline-none group"
            >
              <span
                className={`font-instrument text-[10px] tabular-nums pointer-events-none ${
                  isCrimson ? 'text-[#ef4444]' : 'text-[#8c9099]'
                }`}
              >
                {pct(handles.white)}
              </span>
              <div
                className={`w-2.5 h-2.5 rounded-full border shadow transition-transform ${
                  activeHandle === 'white' ? 'scale-125' : 'group-hover:scale-110'
                } ${
                  isCrimson
                    ? 'bg-[#ef4444] border-black'
                    : 'bg-[#F4F3EF] border-black'
                }`}
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
