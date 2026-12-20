import React, { useRef, useState } from 'react';
import {
  Cpu,
  Crop,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  Redo2,
  RotateCcw,
  RotateCw,
  Sliders,
  Sparkles,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';
import LiveHistogram from './LiveHistogram';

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
  mtfLinked: true,
  histBlack: 0.0,
  histMidtone: 0.5,
  histWhite: 1.0,
  histAuto: true,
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

  const handleHistogramSettingsUpdate = (patch) => {
    setOverrides((prev) => {
      const next = { ...prev };
      Object.keys(patch).forEach((k) => {
        delete next[k];
      });
      return next;
    });
    if (onUpdateSettings) onUpdateSettings(patch);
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
      return;
    }
    const next = [...curvePts, coord].sort((a, b) => a[0] - b[0]);
    const newIdx = next.findIndex(([px, py]) => px === coord[0] && py === coord[1]);
    setDragPtIdx(newIdx);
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
        {/* Shared Interactive 256-Bin Linear RGB Histogram */}
        <LiveHistogram
          variant="panel"
          histogram={histogram}
          renderSettings={localCfg}
          isCrimson={isCrimson}
          onUpdateSettings={handleHistogramSettingsUpdate}
        />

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
              {(() => {
                const mode = String(localCfg.stretchMode || 'asinh').toLowerCase();
                let min = 5;
                let max = 220;
                let step = 5;
                let val = Number(localCfg.asinhBeta ?? 65);
                let display = `${Math.round(val)}`;
                let onSlide = (v) => commitPatch({ asinhBeta: v, revealDeepSky: true });

                if (mode === 'mtf') {
                  min = 0.08;
                  max = 0.55;
                  step = 0.01;
                  val = Number(localCfg.targetBg ?? 0.22);
                  display = `${Math.round(val * 100)}% MTF`;
                  onSlide = (v) => commitPatch({ targetBg: v, histAuto: true, revealDeepSky: true });
                } else if (mode === 'ghs') {
                  min = 0.5;
                  max = 10.0;
                  step = 0.25;
                  val = Number(localCfg.ghsD ?? 3.5);
                  display = `${val.toFixed(2)} GHS`;
                  onSlide = (v) => commitPatch({ ghsD: v, revealDeepSky: true });
                } else if (mode === 'linear') {
                  min = 0;
                  max = 100;
                  step = 1;
                  const mid = Number(localCfg.histMidtone ?? 0.5);
                  val = Math.round(Math.max(0, Math.min(100, ((0.85 - mid) / 0.75) * 100)));
                  display = `${val}% LIN`;
                  onSlide = (v) => {
                    const nextMid = Number(Math.max(0.1, Math.min(0.85, 0.85 - (v / 100) * 0.75)).toFixed(3));
                    commitPatch({ histMidtone: nextMid, histAuto: false, revealDeepSky: true });
                  };
                }

                return (
                  <div key="simple-faint">
                    <div className="flex justify-between items-baseline mb-1">
                      <div>
                        <span className="text-[11px] font-medium">Reveal Faint Details</span>
                        <p className="text-[10px] opacity-50 leading-tight">
                          Pulls hidden nebulae &amp; galaxy arms out of dark shadows
                        </p>
                      </div>
                      <span className="font-instrument text-[10px] opacity-75">{display}</span>
                    </div>
                    <input
                      id="simple-faint"
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={val}
                      onChange={(e) => onSlide(Number(e.target.value))}
                      className="precision-slider"
                    />
                  </div>
                );
              })()}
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
                      onClick={() => setCurveChannel(ch.id)}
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
                    onClick={() => commitPatch({ [activeCurveKey]: [[0, 0], [1, 1]] }, true)}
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
                    r="4.5"
                    fill="#F4F3EF"
                    stroke="#000000"
                    strokeWidth="1.5"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      handleCurveDoubleClick(idx);
                    }}
                  />
                ))}
              </svg>
              <p className="text-[10px] opacity-45">Click line to add anchor · Drag to sculpt · Double-click knot to delete</p>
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
              {localCfg.stretchMode === 'mtf' && (
                <button
                  id="toggle-mtf-linked"
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    commitPatch({ mtfLinked: localCfg.mtfLinked === false }, true);
                  }}
                  className="w-full py-2 px-3 rounded-xl border border-white/[0.08] bg-white/[0.02] flex items-center justify-between text-xs hover:bg-white/[0.04]"
                >
                  <span>Linked RGB Channels (MTF)</span>
                  <span
                    className={`font-instrument text-[10px] ${
                      isCrimson ? 'text-[#ef4444]' : 'text-[#38B2AC]'
                    }`}
                  >
                    {localCfg.mtfLinked !== false ? 'LINKED' : 'UNLINKED'}
                  </span>
                </button>
              )}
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
