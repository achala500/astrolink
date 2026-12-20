import React, { useRef, useState } from 'react';
import {
  Cpu,
  Crop,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Minus,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

const DEFAULTS = {
  clearCityGlow: true,
  gradientOrder: 2,
  neuralDenoise: true,
  denoiseStrength: 0.55,
  deconvolveStars: false,
  deconvIterations: 4,
  scnrGreen: true,
  scnrAmount: 0.65,
  chromaticAlign: false,
  revealDeepSky: true,
  stretchMode: 'asinh',
  targetBg: 0.22,
  asinhBeta: 65.0,
  ghsD: 3.5,
  ghsB: 1.5,
  ghsSp: 0.12,
  ghsHp: 0.92,
  exposure: 0.0,
  contrast: 0.0,
  highlights: 0.0,
  shadows: 0.0,
  blackPoint: 0.0,
  temperature: 0.0,
  tint: 0.0,
  vibrance: 0.12,
  saturation: 0.0,
  starReduction: 0.0,
  waveletSharpen: 0.0,
  localClarity: 0.0,
  palette: 'natural',
  gainR: 1.0,
  gainG: 1.0,
  gainB: 1.0,
  toneCurve: [[0.0, 0.0], [1.0, 1.0]],
  toneCurveR: [[0.0, 0.0], [1.0, 1.0]],
  toneCurveG: [[0.0, 0.0], [1.0, 1.0]],
  toneCurveB: [[0.0, 0.0], [1.0, 1.0]],
  rotateQuarter: 0,
  straightenDeg: 0.0,
  flipH: false,
  flipV: false,
  cropRect: [0.0, 0.0, 1.0, 1.0],
};

const QUICK_LOOKS = [
  {
    id: 'natural',
    label: 'Natural Night',
    patch: {
      stretchMode: 'asinh',
      targetBg: 0.2,
      asinhBeta: 60,
      contrast: 0.08,
      vibrance: 0.15,
      highlights: -0.05,
      shadows: 0.08,
      starReduction: 0.0,
      waveletSharpen: 0.1,
      palette: 'natural',
    },
  },
  {
    id: 'nebula',
    label: 'Deep Nebula Pop',
    patch: {
      stretchMode: 'asinh',
      targetBg: 0.24,
      asinhBeta: 110,
      contrast: 0.22,
      vibrance: 0.35,
      shadows: 0.2,
      highlights: -0.15,
      starReduction: 0.25,
      waveletSharpen: 0.25,
      localClarity: 0.2,
      palette: 'natural',
    },
  },
  {
    id: 'crisp',
    label: 'Crisp & Clean',
    patch: {
      stretchMode: 'ghs',
      ghsD: 4.5,
      ghsSp: 0.12,
      blackPoint: 0.03,
      denoiseStrength: 0.7,
      contrast: 0.18,
      waveletSharpen: 0.35,
      starReduction: 0.18,
    },
  },
  {
    id: 'moon',
    label: 'Moon & Planets',
    patch: {
      stretchMode: 'linear',
      revealDeepSky: false,
      clearCityGlow: false,
      contrast: 0.25,
      highlights: -0.22,
      waveletSharpen: 0.55,
      localClarity: 0.3,
      starReduction: 0.0,
      blackPoint: 0.02,
    },
  },
];

const CURVE_KEYS = {
  rgb: 'toneCurve',
  r: 'toneCurveR',
  g: 'toneCurveG',
  b: 'toneCurveB',
};

export default function PhotoEditorPanel({
  isOpen,
  onClose,
  isCrimson,
  renderSettings,
  histogram,
  neuralProvider,
  computeMs,
  canUndo,
  canRedo,
  beforeAfter,
  onToggleBeforeAfter,
  onUndo,
  onRedo,
  onAutoEnhance,
  onUpdateSettings,
}) {
  const [editorMode, setEditorMode] = useState('simple'); // 'simple' | 'advanced'
  const [curveChannel, setCurveChannel] = useState('rgb'); // 'rgb' | 'r' | 'g' | 'b'
  const [dragPtIdx, setDragPtIdx] = useState(null);
  const [selectedKnotIdx, setSelectedKnotIdx] = useState(0);
  const [curveAnnouncement, setCurveAnnouncement] = useState('');
  const [overrides, setOverrides] = useState({});
  const debounceRef = useRef(null);
  const curveSvgRef = useRef(null);

  const localCfg = { ...DEFAULTS, ...(renderSettings || {}), ...overrides };

  const commitPatch = (patch, immediate = false) => {
    setOverrides((prev) => ({ ...prev, ...patch }));
    if (debounceRef.current) clearTimeout(debounceRef.current);

    const dispatch = () => {
      Promise.resolve(onUpdateSettings(patch));
    };

    if (immediate) {
      dispatch();
    } else {
      debounceRef.current = setTimeout(dispatch, 85);
    }
  };

  if (!isOpen) return null;

  const activeCurveKey = CURVE_KEYS[curveChannel] || 'toneCurve';
  const curvePts = Array.isArray(localCfg[activeCurveKey]) && localCfg[activeCurveKey].length >= 2
    ? localCfg[activeCurveKey]
    : [[0, 0], [1, 1]];
  const safeKnotIdx = Math.max(0, Math.min(selectedKnotIdx, curvePts.length - 1));
  const activeKnot = curvePts[safeKnotIdx] || [0, 0];
  const isEndpointKnot = safeKnotIdx === 0 || safeKnotIdx === curvePts.length - 1;

  let largestGap = 0;
  let largestGapIdx = 0;
  for (let i = 0; i < curvePts.length - 1; i++) {
    const gap = curvePts[i + 1][0] - curvePts[i][0];
    if (gap > largestGap) {
      largestGap = gap;
      largestGapIdx = i;
    }
  }
  const canAddKnot = largestGap >= 0.06;

  const binsR = histogram?.r || [];
  const binsG = histogram?.g || [];
  const binsB = histogram?.b || [];

  const renderHistPath = (bins) => {
    if (!bins.length) return '';
    const w = 260;
    const h = 68;
    const step = w / Math.max(1, bins.length - 1);
    const pts = bins.map((v, i) => `${(i * step).toFixed(1)},${(h - (v / 100) * (h - 6)).toFixed(1)}`);
    return `M0,${h} L${pts.join(' L')} L${w},${h} Z`;
  };

  const renderCurvePath = () => {
    const sorted = [...curvePts].sort((a, b) => a[0] - b[0]);
    return sorted
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(x * 200).toFixed(1)},${((1 - y) * 140).toFixed(1)}`)
      .join(' ');
  };

  const toNormalizedCurveCoords = (e) => {
    const svg = curveSvgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / Math.max(1, rect.height)));
    return [Number(x.toFixed(3)), Number(y.toFixed(3))];
  };

  const handleCurvePointerDown = (e) => {
    const coord = toNormalizedCurveCoords(e);
    if (!coord) return;
    const hitIdx = curvePts.findIndex(([px, py]) => Math.hypot(px - coord[0], py - coord[1]) < 0.08);
    if (hitIdx >= 0) {
      setDragPtIdx(hitIdx);
      setSelectedKnotIdx(hitIdx);
      return;
    }
    const next = [...curvePts, coord].sort((a, b) => a[0] - b[0]);
    const newIdx = next.findIndex(([px, py]) => px === coord[0] && py === coord[1]);
    setDragPtIdx(newIdx);
    setSelectedKnotIdx(newIdx);
    setCurveAnnouncement(
      `Added ${curveChannel.toUpperCase()} knot ${newIdx + 1} at X ${coord[0].toFixed(2)}, Y ${coord[1].toFixed(2)}`
    );
    commitPatch({ [activeCurveKey]: next }, false);
  };

  const handleCurvePointerMove = (e) => {
    if (dragPtIdx === null) return;
    const coord = toNormalizedCurveCoords(e);
    if (!coord) return;
    const next = curvePts.map((pt, idx) => {
      if (idx !== dragPtIdx) return pt;
      if (idx === 0) return [0, coord[1]];
      if (idx === curvePts.length - 1) return [1, coord[1]];
      const minX = curvePts[idx - 1][0] + 0.03;
      const maxX = curvePts[idx + 1][0] - 0.03;
      return [Math.max(minX, Math.min(maxX, coord[0])), coord[1]];
    });
    commitPatch({ [activeCurveKey]: next }, false);
  };

  const handleCurveDoubleClick = (idx) => {
    if (idx <= 0 || idx >= curvePts.length - 1) return;
    const next = curvePts.filter((_, i) => i !== idx);
    setSelectedKnotIdx(Math.max(0, idx - 1));
    setCurveAnnouncement(`Removed ${curveChannel.toUpperCase()} knot ${idx + 1}. ${next.length} knots remaining.`);
    commitPatch({ [activeCurveKey]: next }, true);
  };

  const handleAddCurveKnot = () => {
    if (!canAddKnot) return;
    soundEngine.playClick();
    const p0 = curvePts[largestGapIdx];
    const p1 = curvePts[largestGapIdx + 1];
    const midX = Number(((p0[0] + p1[0]) / 2).toFixed(3));
    const midY = Number(((p0[1] + p1[1]) / 2).toFixed(3));
    const next = [
      ...curvePts.slice(0, largestGapIdx + 1),
      [midX, midY],
      ...curvePts.slice(largestGapIdx + 1),
    ];
    const newIdx = largestGapIdx + 1;
    setSelectedKnotIdx(newIdx);
    setCurveAnnouncement(
      `Added ${curveChannel.toUpperCase()} knot ${newIdx + 1} at X ${midX.toFixed(2)}, Y ${midY.toFixed(2)}`
    );
    commitPatch({ [activeCurveKey]: next }, true);
  };

  const handleRemoveSelectedKnot = () => {
    if (isEndpointKnot) return;
    soundEngine.playClick();
    const next = curvePts.filter((_, i) => i !== safeKnotIdx);
    setSelectedKnotIdx(Math.max(0, safeKnotIdx - 1));
    setCurveAnnouncement(
      `Removed ${curveChannel.toUpperCase()} knot ${safeKnotIdx + 1}. ${next.length} knots remaining.`
    );
    commitPatch({ [activeCurveKey]: next }, true);
  };

  const handleNudgeKnot = (dx, dy) => {
    soundEngine.playClick();
    let updatedX = activeKnot[0];
    let updatedY = Math.max(0, Math.min(1, Number((activeKnot[1] + dy).toFixed(3))));
    if (safeKnotIdx === 0) {
      updatedX = 0;
    } else if (safeKnotIdx === curvePts.length - 1) {
      updatedX = 1;
    } else {
      const minX = curvePts[safeKnotIdx - 1][0] + 0.03;
      const maxX = curvePts[safeKnotIdx + 1][0] - 0.03;
      updatedX = Math.max(minX, Math.min(maxX, Number((activeKnot[0] + dx).toFixed(3))));
    }
    const next = curvePts.map((pt, idx) => (idx === safeKnotIdx ? [updatedX, updatedY] : pt));
    setCurveAnnouncement(
      `${curveChannel.toUpperCase()} knot ${safeKnotIdx + 1} moved to X ${updatedX.toFixed(2)}, Y ${updatedY.toFixed(2)}`
    );
    commitPatch({ [activeCurveKey]: next }, true);
  };

  const applyAspectCrop = (aspect) => {
    soundEngine.playClick();
    if (aspect === 'full') {
      commitPatch({ cropRect: [0, 0, 1, 1] }, true);
    } else if (aspect === '16:9') {
      commitPatch({ cropRect: [0, 0.14, 1, 0.72] }, true);
    } else if (aspect === '4:3') {
      commitPatch({ cropRect: [0.06, 0.06, 0.88, 0.88] }, true);
    } else if (aspect === '1:1') {
      commitPatch({ cropRect: [0.16, 0.08, 0.68, 0.84] }, true);
    }
  };

  const renderSlider = (id, label, hint, key, min, max, step, fmt = (v) => v.toFixed(2)) => (
    <div key={id}>
      <div className="flex justify-between items-baseline mb-1">
        <div>
          <span className="text-[11px] font-medium">{label}</span>
          {hint && <p className="text-[10px] opacity-50 leading-tight">{hint}</p>}
        </div>
        <span className="font-instrument text-[10px] opacity-75">{fmt(Number(localCfg[key] ?? 0))}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={localCfg[key] ?? 0}
        onChange={(e) => commitPatch({ [key]: Number(e.target.value) })}
        className="precision-slider"
      />
    </div>
  );

  return (
    <aside
      aria-label="Inbuilt Photo Editor and Neural Lab"
      className={`fixed top-20 right-4 bottom-24 z-40 w-[92vw] max-w-sm rounded-2xl border shadow-2xl flex flex-col overflow-hidden spring-transition ${
        isCrimson
          ? 'bg-black/95 border-red-900/50 text-red-400'
          : 'instrument-panel text-[#F4F3EF]'
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-white/[0.08] space-y-2.5 flex-shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sliders className={`w-4 h-4 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider">Photo Editor</h2>
              <p className="font-instrument text-[10px] opacity-55">
                {neuralProvider || 'Ready'} · {computeMs ? `${computeMs}ms` : 'Standby'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              id="editor-undo-btn"
              type="button"
              disabled={!canUndo}
              onClick={() => {
                soundEngine.playClick();
                setOverrides({});
                if (onUndo) onUndo();
              }}
              className="p-1.5 rounded-lg hover:bg-white/10 opacity-75 disabled:opacity-25"
              title="Undo Last Edit"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              id="editor-redo-btn"
              type="button"
              disabled={!canRedo}
              onClick={() => {
                soundEngine.playClick();
                setOverrides({});
                if (onRedo) onRedo();
              }}
              className="p-1.5 rounded-lg hover:bg-white/10 opacity-75 disabled:opacity-25"
              title="Redo Edit"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              id="grading-reset-defaults"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                if (debounceRef.current) clearTimeout(debounceRef.current);
                setOverrides({});
                onUpdateSettings(DEFAULTS);
              }}
              className="p-1.5 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
              title="Reset All Edits"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              id="grading-close"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onClose();
              }}
              className="p-1.5 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
              title="Close Editor"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mode Switcher + Magic Auto-Fix + Before/After */}
        <div className="flex items-center gap-1.5">
          <div className="flex flex-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.08]">
            {[
              { id: 'simple', label: 'Simple' },
              { id: 'advanced', label: 'Advanced' },
            ].map((tab) => (
              <button
                key={tab.id}
                id={`editor-mode-${tab.id}`}
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  setEditorMode(tab.id);
                }}
                className={`flex-1 py-1 rounded-md text-[11px] font-medium transition-all ${
                  editorMode === tab.id ? 'bg-[#F4F3EF] text-black' : 'opacity-65 hover:opacity-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            id="editor-auto-fix"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              setOverrides({});
              if (onAutoEnhance) onAutoEnhance();
            }}
            className="h-8 px-3 rounded-lg bg-[#E5A93C] text-black font-semibold text-[11px] flex items-center gap-1 hover:bg-[#efc064]"
            title="Measure image stats and apply automatic balanced enhancements"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Auto-Fix</span>
          </button>

          <button
            id="editor-before-after"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              if (onToggleBeforeAfter) onToggleBeforeAfter();
            }}
            className={`h-8 px-2.5 rounded-lg border text-[11px] flex items-center gap-1 ${
              beforeAfter ? 'bg-[#38B2AC] text-black border-[#38B2AC] font-semibold' : 'border-white/15 opacity-75'
            }`}
            title="Compare Raw Frame #1 vs Edited Master"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
        {/* Live 64-Bin RGB Histogram */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60">LIVE LIGHT & COLOR HISTOGRAM</span>
            <span className="font-instrument text-[10px] opacity-50">64 BINS</span>
          </div>
          <div className="rounded-xl bg-black/80 border border-white/[0.08] p-2">
            {binsR.length > 0 ? (
              <svg viewBox="0 0 260 68" className="w-full h-14 block">
                <path d={renderHistPath(binsR)} fill="rgba(239,68,68,0.28)" stroke="#ef4444" strokeWidth="1" />
                {!isCrimson && (
                  <>
                    <path d={renderHistPath(binsG)} fill="rgba(56,178,172,0.22)" stroke="#38B2AC" strokeWidth="1" />
                    <path d={renderHistPath(binsB)} fill="rgba(96,165,250,0.22)" stroke="#60a5fa" strokeWidth="1" />
                  </>
                )}
              </svg>
            ) : (
              <div className="h-14 flex items-center justify-center font-instrument text-[10px] opacity-40">
                DROP OR CAPTURE PHOTOS TO EDIT
              </div>
            )}
          </div>
        </div>

        {/* PLAIN-LANGUAGE SIMPLE MODE */}
        {editorMode === 'simple' && (
          <>
            {/* One-Tap Quick Looks */}
            <div className="space-y-2 pt-2 border-t border-white/[0.07]">
              <span className="label-micro opacity-60 flex items-center gap-1.5">
                <Sparkles className="w-3 h-3" /> Quick Looks
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {QUICK_LOOKS.map((look) => (
                  <button
                    key={look.id}
                    id={`quick-look-${look.id}`}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick();
                      commitPatch(look.patch, true);
                    }}
                    className="py-2 px-2.5 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-left text-[11px] font-medium"
                  >
                    {look.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Plain-Talking Sliders */}
            <div className="space-y-4 pt-2 border-t border-white/[0.07]">
              {renderSlider(
                'simple-brightness',
                'Overall Brightness',
                'Brightens or dims the whole photo',
                'exposure',
                -1.5,
                1.5,
                0.05,
                (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV`
              )}
              {renderSlider(
                'simple-faint',
                'Reveal Faint Details',
                'Pulls hidden nebulae & galaxy arms out of dark shadows',
                'asinhBeta',
                5,
                220,
                5,
                (v) => `${Math.round(v)}`
              )}
              {renderSlider(
                'simple-sky-dark',
                'Sky Darkness',
                'Makes empty night sky deeper black without losing dust',
                'blackPoint',
                0.0,
                0.22,
                0.005,
                (v) => `${Math.round(v * 100)}%`
              )}
              {renderSlider(
                'simple-contrast',
                'Contrast',
                'Makes bright cores pop against darker lanes',
                'contrast',
                -0.6,
                0.8,
                0.04,
                (v) => `${Math.round(v * 100)}`
              )}
              {renderSlider(
                'simple-shadows',
                'Lift Dark Areas',
                'Brings out dim dust wisps and outer spiral arms',
                'shadows',
                -0.5,
                0.8,
                0.04,
                (v) => `${Math.round(v * 100)}`
              )}
              {renderSlider(
                'simple-highlights',
                'Tame Bright Cores',
                'Prevents Orion / Andromeda cores from blowing out white',
                'highlights',
                -0.8,
                0.5,
                0.04,
                (v) => `${Math.round(v * 100)}`
              )}
            </div>

            {/* Clean-Up Toggles in Plain English */}
            <div className="space-y-3 pt-2 border-t border-white/[0.07]">
              <button
                id="toggle-clear-city-glow"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  commitPatch({ clearCityGlow: !localCfg.clearCityGlow }, true);
                }}
                className="w-full py-2 px-3 rounded-xl border border-white/[0.08] bg-white/[0.02] flex items-center justify-between"
              >
                <div className="text-left">
                  <div className="text-[11px] font-medium">Remove City Light Glow</div>
                  <div className="text-[10px] opacity-50">Balances orange/gray streetlight haze across sky</div>
                </div>
                <span className="font-instrument text-[10px] text-[#38B2AC]">
                  {localCfg.clearCityGlow ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                id="toggle-scnr-green"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  commitPatch({ scnrGreen: !localCfg.scnrGreen }, true);
                }}
                className="w-full py-2 px-3 rounded-xl border border-white/[0.08] bg-white/[0.02] flex items-center justify-between"
              >
                <div className="text-left">
                  <div className="text-[11px] font-medium">Fix Green Sky Cast</div>
                  <div className="text-[10px] opacity-50">Neutralizes green sensor tint cleanly</div>
                </div>
                <span className="font-instrument text-[10px] text-[#38B2AC]">
                  {localCfg.scnrGreen ? 'ON' : 'OFF'}
                </span>
              </button>

              {renderSlider(
                'slider-denoise-strength',
                'Smooth Noise & Grain',
                'Reduces grainy specks while keeping sharp stars intact',
                'denoiseStrength',
                0,
                1.2,
                0.05,
                (v) => `${Math.round(v * 100)}%`
              )}
              {renderSlider(
                'simple-sharpen',
                'Crisp Details',
                'Sharpens gas filaments and lunar/planetary craters',
                'waveletSharpen',
                0,
                1.0,
                0.05,
                (v) => `${Math.round(v * 100)}%`
              )}
              {renderSlider(
                'simple-shrink-stars',
                'Shrink Crowded Stars',
                'Tones down tiny stars so nebulae & galaxies stand out',
                'starReduction',
                0,
                1.0,
                0.05,
                (v) => `${Math.round(v * 100)}%`
              )}
            </div>

            {/* Color & Framing */}
            <div className="space-y-3.5 pt-2 border-t border-white/[0.07]">
              {renderSlider(
                'simple-temp',
                'Warmth (Cool Blue to Warm Amber)',
                null,
                'temperature',
                -0.6,
                0.6,
                0.03,
                (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}`
              )}
              {renderSlider(
                'simple-vibrance',
                'Color Pop (Safe Vibrance)',
                'Boosts muted nebula reds/blues without clipping bright stars',
                'vibrance',
                -0.5,
                0.9,
                0.04,
                (v) => `${Math.round(v * 100)}%`
              )}

              <div className="space-y-2 pt-1">
                <div className="label-micro opacity-60 flex items-center gap-1.5">
                  <Crop className="w-3 h-3" /> Rotate, Flip & Crop
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => commitPatch({ rotateQuarter: (Number(localCfg.rotateQuarter || 0) + 1) % 4 }, true)}
                    className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] flex items-center gap-1 text-[11px]"
                  >
                    <RotateCw className="w-3 h-3" /> 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => commitPatch({ flipH: !localCfg.flipH }, true)}
                    className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] flex items-center gap-1 text-[11px]"
                  >
                    <FlipHorizontal2 className="w-3 h-3" /> Flip H
                  </button>
                  <button
                    type="button"
                    onClick={() => commitPatch({ flipV: !localCfg.flipV }, true)}
                    className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] flex items-center gap-1 text-[11px]"
                  >
                    <FlipVertical2 className="w-3 h-3" /> Flip V
                  </button>
                  {['full', '16:9', '4:3', '1:1'].map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => applyAspectCrop(ratio)}
                      className="px-2 py-1 rounded-lg border border-white/10 font-instrument text-[10px] hover:bg-white/10"
                    >
                      {ratio === 'full' ? 'ORIG' : ratio}
                    </button>
                  ))}
                </div>
                {renderSlider(
                  'simple-straighten',
                  'Fine Horizon Tilt',
                  null,
                  'straightenDeg',
                  -15,
                  15,
                  0.5,
                  (v) => `${v.toFixed(1)}°`
                )}
              </div>
            </div>
          </>
        )}

        {/* ADVANCED SCIENTIFIC & PRO GRADING LAB */}
        {editorMode === 'advanced' && (
          <>
            {/* Interactive Draggable Tone Curve Editor */}
            <div className="space-y-2 pt-2 border-t border-white/[0.07]">
              <div className="flex items-center justify-between">
                <span className="label-micro opacity-60">INTERACTIVE TONE CURVE</span>
                <div className="flex gap-1 font-instrument text-[10px]">
                  {[
                    { id: 'rgb', label: 'RGB' },
                    { id: 'r', label: 'R' },
                    { id: 'g', label: 'G' },
                    { id: 'b', label: 'B' },
                  ].map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => {
                        setCurveChannel(ch.id);
                        setSelectedKnotIdx(0);
                      }}
                      className={`px-2 py-0.5 rounded border ${
                        curveChannel === ch.id
                          ? 'bg-[#F4F3EF] text-black border-white font-semibold'
                          : 'border-white/10 opacity-60'
                      }`}
                    >
                      {ch.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKnotIdx(0);
                      setCurveAnnouncement(`Reset ${curveChannel.toUpperCase()} tone curve to flat.`);
                      commitPatch({ [activeCurveKey]: [[0, 0], [1, 1]] }, true);
                    }}
                    className="px-1.5 py-0.5 rounded border border-white/10 opacity-60 hover:opacity-100"
                    title="Reset active curve"
                  >
                    Flat
                  </button>
                </div>
              </div>

              <svg
                id="tone-curve-svg"
                ref={curveSvgRef}
                role="img"
                aria-label={`${curveChannel.toUpperCase()} tone curve with ${curvePts.length} knots`}
                viewBox="0 0 200 140"
                onPointerDown={handleCurvePointerDown}
                onPointerMove={handleCurvePointerMove}
                onPointerUp={() => setDragPtIdx(null)}
                onPointerLeave={() => setDragPtIdx(null)}
                className="w-full h-32 rounded-xl bg-black border border-white/10 cursor-crosshair select-none touch-none"
              >
                <line x1="0" y1="140" x2="200" y2="0" stroke="rgba(255,255,255,0.1)" strokeDasharray="3 3" />
                <line x1="66" y1="0" x2="66" y2="140" stroke="rgba(255,255,255,0.05)" />
                <line x1="133" y1="0" x2="133" y2="140" stroke="rgba(255,255,255,0.05)" />
                <line x1="0" y1="46" x2="200" y2="46" stroke="rgba(255,255,255,0.05)" />
                <line x1="0" y1="93" x2="200" y2="93" stroke="rgba(255,255,255,0.05)" />

                <path
                  d={renderCurvePath()}
                  fill="none"
                  stroke={
                    curveChannel === 'r'
                      ? '#ef4444'
                      : curveChannel === 'g'
                        ? '#38B2AC'
                        : curveChannel === 'b'
                          ? '#60a5fa'
                          : '#E5A93C'
                  }
                  strokeWidth="2"
                />
                {curvePts.map(([px, py], idx) => (
                  <circle
                    key={idx}
                    cx={px * 200}
                    cy={(1 - py) * 140}
                    r={idx === safeKnotIdx ? '5.5' : '4.5'}
                    fill={idx === safeKnotIdx ? (isCrimson ? '#ef4444' : '#E5A93C') : '#F4F3EF'}
                    stroke="#000000"
                    strokeWidth="1.5"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      handleCurveDoubleClick(idx);
                    }}
                  />
                ))}
              </svg>

              {/* Keyboard & Single-Pointer Tone Curve Knot Controls */}
              <div
                role="group"
                aria-label="Tone curve knot controls"
                className="p-2 rounded-xl border border-white/[0.08] bg-white/[0.02] space-y-2"
              >
                <div className="flex items-center gap-1.5">
                  <select
                    id="tone-curve-knot-select"
                    aria-label="Select tone curve knot"
                    value={safeKnotIdx}
                    onChange={(e) => {
                      const nextIdx = Number(e.target.value);
                      setSelectedKnotIdx(nextIdx);
                      const pt = curvePts[nextIdx];
                      if (pt) {
                        setCurveAnnouncement(
                          `Selected ${curveChannel.toUpperCase()} knot ${nextIdx + 1} at X ${pt[0].toFixed(2)}, Y ${pt[1].toFixed(2)}`
                        );
                      }
                    }}
                    className={`flex-1 h-7 px-2 rounded-lg bg-black border border-white/15 font-instrument text-[10px] focus-visible:outline-none focus-visible:ring-2 ${
                      isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                    }`}
                  >
                    {curvePts.map(([px, py], idx) => (
                      <option key={idx} value={idx}>
                        {`Knot ${idx + 1}${idx === 0 ? ' (Black)' : idx === curvePts.length - 1 ? ' (White)' : ''} · (${px.toFixed(2)}, ${py.toFixed(2)})`}
                      </option>
                    ))}
                  </select>
                  <button
                    id="tone-curve-add-knot"
                    type="button"
                    disabled={!canAddKnot}
                    onClick={handleAddCurveKnot}
                    aria-label="Add tone curve knot"
                    title="Add tone curve knot"
                    className={`h-7 px-2 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/10 disabled:opacity-35 flex items-center gap-1 font-instrument text-[10px] focus-visible:outline-none focus-visible:ring-2 ${
                      isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                    }`}
                  >
                    <Plus className="w-3 h-3" aria-hidden="true" />
                    <span>Add</span>
                  </button>
                  <button
                    id="tone-curve-remove-knot"
                    type="button"
                    disabled={isEndpointKnot}
                    onClick={handleRemoveSelectedKnot}
                    aria-label="Delete selected tone curve knot"
                    title={isEndpointKnot ? 'Endpoint knots cannot be deleted' : 'Delete selected knot'}
                    className={`h-7 px-2 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/10 disabled:opacity-35 flex items-center gap-1 font-instrument text-[10px] focus-visible:outline-none focus-visible:ring-2 ${
                      isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                    }`}
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5 font-instrument text-[10px]">
                  <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-black/60 border border-white/10">
                    <span className="opacity-65">X {activeKnot[0].toFixed(2)}</span>
                    <div className="flex items-center gap-1">
                      <button
                        id="tone-curve-x-dec"
                        type="button"
                        disabled={isEndpointKnot}
                        onClick={() => handleNudgeKnot(-0.05, 0)}
                        aria-label="Decrease knot X input"
                        title="Decrease X (-0.05)"
                        className={`h-6 w-6 rounded border border-white/15 bg-white/[0.04] hover:bg-white/10 disabled:opacity-35 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 ${
                          isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                        }`}
                      >
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <button
                        id="tone-curve-x-inc"
                        type="button"
                        disabled={isEndpointKnot}
                        onClick={() => handleNudgeKnot(0.05, 0)}
                        aria-label="Increase knot X input"
                        title="Increase X (+0.05)"
                        className={`h-6 w-6 rounded border border-white/15 bg-white/[0.04] hover:bg-white/10 disabled:opacity-35 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 ${
                          isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                        }`}
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-black/60 border border-white/10">
                    <span className="opacity-65">Y {activeKnot[1].toFixed(2)}</span>
                    <div className="flex items-center gap-1">
                      <button
                        id="tone-curve-y-dec"
                        type="button"
                        onClick={() => handleNudgeKnot(0, -0.05)}
                        aria-label="Decrease knot Y output"
                        title="Decrease Y (-0.05)"
                        className={`h-6 w-6 rounded border border-white/15 bg-white/[0.04] hover:bg-white/10 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 ${
                          isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                        }`}
                      >
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <button
                        id="tone-curve-y-inc"
                        type="button"
                        onClick={() => handleNudgeKnot(0, 0.05)}
                        aria-label="Increase knot Y output"
                        title="Increase Y (+0.05)"
                        className={`h-6 w-6 rounded border border-white/15 bg-white/[0.04] hover:bg-white/10 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 ${
                          isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
                        }`}
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>

                <div
                  id="tone-curve-live-status"
                  className="sr-only"
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  {curveAnnouncement}
                </div>
              </div>

              <p className="text-[10px] opacity-45">Click line to add anchor · Drag or use steppers to sculpt · Double-click or Del to remove</p>
            </div>

            {/* Stretch Function Selector (Arcsinh / MTF / GHS / Linear) */}
            <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
              <div className="flex items-center justify-between">
                <span className="label-micro opacity-60">DISPLAY TRANSFER FUNCTION</span>
                <button
                  id="toggle-reveal-deep-sky"
                  type="button"
                  onClick={() => commitPatch({ revealDeepSky: !localCfg.revealDeepSky }, true)}
                  className={`px-2 py-0.5 rounded font-instrument text-[10px] border ${
                    localCfg.revealDeepSky ? 'bg-[#E5A93C] text-black border-[#E5A93C]' : 'border-white/15 opacity-55'
                  }`}
                >
                  {localCfg.revealDeepSky ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1">
                {[
                  { id: 'asinh', label: 'Arcsinh' },
                  { id: 'mtf', label: 'MTF' },
                  { id: 'ghs', label: 'GHS' },
                  { id: 'linear', label: 'Linear' },
                ].map((m) => (
                  <button
                    key={m.id}
                    id={`stretch-mode-${m.id}`}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick();
                      commitPatch({ stretchMode: m.id, revealDeepSky: true }, true);
                    }}
                    className={`py-1.5 rounded-lg font-instrument text-[10px] uppercase border ${
                      localCfg.stretchMode === m.id
                        ? 'bg-[#F4F3EF] text-black border-white font-semibold'
                        : 'border-white/10 bg-white/[0.02] opacity-65 hover:opacity-100'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {renderSlider('slider-target-bg', 'Target Sky Pedestal', null, 'targetBg', 0.08, 0.45, 0.01, (v) => `${Math.round(v * 100)}%`)}
              {localCfg.stretchMode === 'asinh' &&
                renderSlider('slider-asinh-beta', 'Arcsinh Stretch β', null, 'asinhBeta', 5, 250, 5, (v) => `${Math.round(v)}`)}

              {localCfg.stretchMode === 'ghs' && (
                <div className="space-y-2.5">
                  {renderSlider('slider-ghs-d', 'GHS Stretch Factor (D)', null, 'ghsD', 0.5, 10, 0.25)}
                  {renderSlider('slider-ghs-b', 'GHS Local Intensity (b)', null, 'ghsB', 0.3, 5, 0.1)}
                  {renderSlider('slider-ghs-sp', 'Symmetry Point (SP)', null, 'ghsSp', 0.02, 0.65, 0.01)}
                  {renderSlider('slider-ghs-hp', 'Highlight Protect (HP)', null, 'ghsHp', 0.6, 1.0, 0.02)}
                </div>
              )}
            </div>

            {/* Narrowband Palette & Color Calibration */}
            <div className="space-y-3 pt-2 border-t border-white/[0.07]">
              <span className="label-micro opacity-60">EMISSION PALETTE & GAIN</span>
              <div className="grid grid-cols-4 gap-1">
                {['natural', 'hoo', 'sho', 'foraxx'].map((pal) => (
                  <button
                    key={pal}
                    type="button"
                    onClick={() => commitPatch({ palette: pal }, true)}
                    className={`py-1 rounded-lg font-instrument text-[10px] uppercase border ${
                      localCfg.palette === pal ? 'bg-[#38B2AC] text-black border-[#38B2AC] font-semibold' : 'border-white/10 opacity-65'
                    }`}
                  >
                    {pal}
                  </button>
                ))}
              </div>
              {renderSlider('adv-gain-r', 'Red Channel Gain', null, 'gainR', 0.6, 1.4, 0.02)}
              {renderSlider('adv-gain-g', 'Green Channel Gain', null, 'gainG', 0.6, 1.4, 0.02)}
              {renderSlider('adv-gain-b', 'Blue Channel Gain', null, 'gainB', 0.6, 1.4, 0.02)}
              {renderSlider('adv-scnr', 'SCNR Green Suppression', null, 'scnrAmount', 0.0, 1.0, 0.05)}
            </div>

            {/* Wavelets, Deconvolution & Star Control */}
            <div className="space-y-3 pt-2 border-t border-white/[0.07]">
              <div className="flex items-center justify-between">
                <span className="label-micro opacity-60 flex items-center gap-1.5">
                  <Cpu className="w-3 h-3" /> Star PSF RL Deconvolution
                </span>
                <button
                  id="toggle-deconvolve"
                  type="button"
                  onClick={() => commitPatch({ deconvolveStars: !localCfg.deconvolveStars }, true)}
                  className={`px-2 py-0.5 rounded font-instrument text-[10px] border ${
                    localCfg.deconvolveStars ? 'bg-[#E5A93C] text-black border-[#E5A93C]' : 'border-white/15 opacity-55'
                  }`}
                >
                  {localCfg.deconvolveStars ? 'ON' : 'OFF'}
                </button>
              </div>
              {localCfg.deconvolveStars &&
                renderSlider('slider-deconv-iters', 'RL Iterations', null, 'deconvIterations', 1, 12, 1, (v) => `${Math.round(v)}`)}
              {renderSlider('adv-clarity', 'Mid-Scale Local Clarity', null, 'localClarity', -0.4, 0.8, 0.04)}
              {renderSlider('adv-gradient-order', 'Skyglow Polynomial Order', null, 'gradientOrder', 1, 4, 1, (v) => `Deg ${Math.round(v)}`)}

              <button
                id="toggle-chromatic-align"
                type="button"
                onClick={() => commitPatch({ chromaticAlign: !localCfg.chromaticAlign }, true)}
                className="w-full py-2 px-3 rounded-xl border border-white/[0.08] bg-white/[0.02] flex items-center justify-between text-xs hover:bg-white/[0.04]"
              >
                <span>Atmospheric Dispersion Align</span>
                <span className="font-instrument text-[10px] opacity-75">
                  {localCfg.chromaticAlign ? 'ACTIVE' : 'OFF'}
                </span>
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
