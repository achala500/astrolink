import React, { useState, useRef } from 'react';
import { Sliders, X, Cpu, Sparkles, Crosshair, RotateCcw } from 'lucide-react';
import { soundEngine } from '../utils/audio';

const DEFAULTS = {
  clearCityGlow: true,
  gradientOrder: 2,
  neuralDenoise: true,
  denoiseStrength: 0.55,
  deconvolveStars: false,
  deconvIterations: 4,
  scnrGreen: true,
  chromaticAlign: true,
  revealDeepSky: true,
  stretchMode: 'asinh',
  targetBg: 0.22,
  asinhBeta: 65.0,
};

export default function NeuralGradingPanel({
  isOpen,
  onClose,
  isCrimson,
  renderSettings,
  histogram,
  neuralProvider,
  computeMs,
  onUpdateSettings,
}) {
  const [overrides, setOverrides] = useState({});
  const debounceRef = useRef(null);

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
      debounceRef.current = setTimeout(dispatch, 90);
    }
  };

  if (!isOpen) return null;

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

  return (
    <aside
      aria-label="Neural and Optical Grading Drawer"
      className={`fixed top-20 right-4 bottom-24 z-40 w-[90vw] max-w-xs rounded-2xl border shadow-2xl flex flex-col overflow-hidden spring-transition ${
        isCrimson
          ? 'bg-black/95 border-red-900/50 text-red-400'
          : 'instrument-panel text-[#F4F3EF]'
      }`}
    >
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-white/[0.08] flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-2">
          <Cpu className={`w-4 h-4 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider">Neural Grading</h2>
            <p className="font-instrument text-[10px] opacity-55">
              {neuralProvider || 'ONNXRuntime'} · {computeMs ? `${computeMs}ms` : 'Standby'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            id="grading-reset-defaults"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              if (debounceRef.current) clearTimeout(debounceRef.current);
              setOverrides({});
              onUpdateSettings(DEFAULTS);
            }}
            className="p-1.5 rounded-lg hover:bg-white/10 opacity-60 hover:opacity-100 transition-opacity"
            title="Reset Grading Parameters"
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
            className="p-1.5 rounded-lg hover:bg-white/10 opacity-60 hover:opacity-100 transition-opacity"
            title="Close Panel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
        {/* 64-Bin RGB Logarithmic Histogram */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60">LOG RGB HISTOGRAM</span>
            <span className="font-instrument text-[10px] opacity-50">64 BINS</span>
          </div>
          <div className="rounded-xl bg-black/80 border border-white/[0.08] p-2">
            {binsR.length > 0 ? (
              <svg viewBox="0 0 260 68" className="w-full h-16 block">
                <path d={renderHistPath(binsR)} fill={isCrimson ? 'rgba(239,68,68,0.28)' : 'rgba(239,68,68,0.28)'} stroke="#ef4444" strokeWidth="1" />
                {!isCrimson && (
                  <>
                    <path d={renderHistPath(binsG)} fill="rgba(56,178,172,0.22)" stroke="#38B2AC" strokeWidth="1" />
                    <path d={renderHistPath(binsB)} fill="rgba(96,165,250,0.22)" stroke="#60a5fa" strokeWidth="1" />
                  </>
                )}
              </svg>
            ) : (
              <div className="h-16 flex items-center justify-center font-instrument text-[10px] opacity-40">
                AWAITING PHOTON INTEGRATION
              </div>
            )}
          </div>
        </div>

        {/* Display Transfer Curve */}
        <div className="space-y-2.5 pt-1 border-t border-white/[0.07]">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Sparkles className="w-3 h-3" /> Stretch Transfer
            </span>
            <button
              id="toggle-reveal-deep-sky"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                commitPatch({ revealDeepSky: !localCfg.revealDeepSky }, true);
              }}
              className={`px-2 py-0.5 rounded font-instrument text-[10px] border ${
                localCfg.revealDeepSky
                  ? isCrimson
                    ? 'bg-red-600 text-black border-red-500'
                    : 'bg-[#E5A93C] text-black border-[#E5A93C]'
                  : 'border-white/15 opacity-55'
              }`}
            >
              {localCfg.revealDeepSky ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {[
              { id: 'asinh', label: 'Arcsinh' },
              { id: 'mtf', label: 'MTF' },
              { id: 'linear', label: 'Linear' },
            ].map((mode) => (
              <button
                key={mode.id}
                id={`stretch-mode-${mode.id}`}
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  commitPatch({ stretchMode: mode.id, revealDeepSky: true }, true);
                }}
                className={`py-1.5 rounded-lg font-instrument text-[10px] uppercase border transition-all ${
                  localCfg.stretchMode === mode.id
                    ? isCrimson
                      ? 'bg-red-600 text-black border-red-500 font-semibold'
                      : 'bg-[#F4F3EF] text-black border-white font-semibold'
                    : 'border-white/10 bg-white/[0.02] opacity-65 hover:opacity-100'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <div>
            <div className="flex justify-between font-instrument text-[10px] mb-1 opacity-75">
              <span>TARGET SKY PEDESTAL</span>
              <span>{(localCfg.targetBg * 100).toFixed(0)}%</span>
            </div>
            <input
              id="slider-target-bg"
              type="range"
              min="0.08"
              max="0.45"
              step="0.01"
              value={localCfg.targetBg}
              onChange={(e) => commitPatch({ targetBg: Number(e.target.value) })}
              className="precision-slider"
            />
          </div>

          {localCfg.stretchMode === 'asinh' && (
            <div>
              <div className="flex justify-between font-instrument text-[10px] mb-1 opacity-75">
                <span>ARCSINH STRETCH BETA</span>
                <span>{Math.round(localCfg.asinhBeta)}</span>
              </div>
              <input
                id="slider-asinh-beta"
                type="range"
                min="5"
                max="250"
                step="5"
                value={localCfg.asinhBeta}
                onChange={(e) => commitPatch({ asinhBeta: Number(e.target.value) })}
                className="precision-slider"
              />
            </div>
          )}
        </div>

        {/* Skyglow Polynomial Extraction */}
        <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Sliders className="w-3 h-3" /> Clear City Glow
            </span>
            <button
              id="toggle-clear-city-glow"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                commitPatch({ clearCityGlow: !localCfg.clearCityGlow }, true);
              }}
              className={`px-2 py-0.5 rounded font-instrument text-[10px] border ${
                localCfg.clearCityGlow
                  ? isCrimson
                    ? 'bg-red-600 text-black border-red-500'
                    : 'bg-[#38B2AC] text-black border-[#38B2AC]'
                  : 'border-white/15 opacity-55'
              }`}
            >
              {localCfg.clearCityGlow ? 'ON' : 'OFF'}
            </button>
          </div>
          {localCfg.clearCityGlow && (
            <div className="flex items-center justify-between gap-2">
              <span className="font-instrument text-[10px] opacity-65">POLYNOMIAL ORDER</span>
              <div className="flex gap-1">
                {[1, 2, 3, 4].map((ord) => (
                  <button
                    key={ord}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick();
                      commitPatch({ gradientOrder: ord }, true);
                    }}
                    className={`w-7 h-6 rounded font-instrument text-[10px] border ${
                      localCfg.gradientOrder === ord
                        ? isCrimson
                          ? 'bg-red-600 text-black border-red-500'
                          : 'bg-[#F4F3EF] text-black border-white'
                        : 'border-white/10 opacity-60 hover:opacity-100'
                    }`}
                  >
                    {ord}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* AstroNet Wavelet Neural Denoise */}
        <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Cpu className="w-3 h-3" /> Wavelet Neural Denoise
            </span>
            <button
              id="toggle-neural-denoise"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                commitPatch({ neuralDenoise: !localCfg.neuralDenoise }, true);
              }}
              className={`px-2 py-0.5 rounded font-instrument text-[10px] border ${
                localCfg.neuralDenoise
                  ? isCrimson
                    ? 'bg-red-600 text-black border-red-500'
                    : 'bg-[#E5A93C] text-black border-[#E5A93C]'
                  : 'border-white/15 opacity-55'
              }`}
            >
              {localCfg.neuralDenoise ? 'ON' : 'OFF'}
            </button>
          </div>
          {localCfg.neuralDenoise && (
            <div>
              <div className="flex justify-between font-instrument text-[10px] mb-1 opacity-75">
                <span>GARROTE STRENGTH</span>
                <span>{localCfg.denoiseStrength.toFixed(2)}</span>
              </div>
              <input
                id="slider-denoise-strength"
                type="range"
                min="0"
                max="1.2"
                step="0.05"
                value={localCfg.denoiseStrength}
                onChange={(e) => commitPatch({ denoiseStrength: Number(e.target.value) })}
                className="precision-slider"
              />
            </div>
          )}
        </div>

        {/* Empirical PSF Richardson-Lucy Deconvolution */}
        <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60 flex items-center gap-1.5">
              <Crosshair className="w-3 h-3" /> Star PSF Deconvolution
            </span>
            <button
              id="toggle-deconvolve"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                commitPatch({ deconvolveStars: !localCfg.deconvolveStars }, true);
              }}
              className={`px-2 py-0.5 rounded font-instrument text-[10px] border ${
                localCfg.deconvolveStars
                  ? isCrimson
                    ? 'bg-red-600 text-black border-red-500'
                    : 'bg-[#E5A93C] text-black border-[#E5A93C]'
                  : 'border-white/15 opacity-55'
              }`}
            >
              {localCfg.deconvolveStars ? 'ON' : 'OFF'}
            </button>
          </div>
          {localCfg.deconvolveStars && (
            <div>
              <div className="flex justify-between font-instrument text-[10px] mb-1 opacity-75">
                <span>RL ITERATIONS</span>
                <span>{localCfg.deconvIterations}</span>
              </div>
              <input
                id="slider-deconv-iters"
                type="range"
                min="1"
                max="12"
                step="1"
                value={localCfg.deconvIterations}
                onChange={(e) => commitPatch({ deconvIterations: Number(e.target.value) })}
                className="precision-slider"
              />
            </div>
          )}
        </div>

        {/* Chromatic & SCNR Micro-Toggles */}
        <div className="space-y-2 pt-2 border-t border-white/[0.07]">
          <button
            id="toggle-scnr-green"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              commitPatch({ scnrGreen: !localCfg.scnrGreen }, true);
            }}
            className="w-full py-2 px-3 rounded-xl border border-white/[0.08] bg-white/[0.02] flex items-center justify-between text-xs hover:bg-white/[0.04]"
          >
            <span>SCNR Green Suppression</span>
            <span className="font-instrument text-[10px] opacity-75">{localCfg.scnrGreen ? 'ACTIVE' : 'OFF'}</span>
          </button>

          <button
            id="toggle-chromatic-align"
            type="button"
            onClick={() => {
              soundEngine.playClick();
              commitPatch({ chromaticAlign: !localCfg.chromaticAlign }, true);
            }}
            className="w-full py-2 px-3 rounded-xl border border-white/[0.08] bg-white/[0.02] flex items-center justify-between text-xs hover:bg-white/[0.04]"
          >
            <span>Atmospheric Dispersion Align</span>
            <span className="font-instrument text-[10px] opacity-75">{localCfg.chromaticAlign ? 'ACTIVE' : 'OFF'}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
