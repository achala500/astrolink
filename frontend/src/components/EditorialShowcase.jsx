import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  ArrowRight,
  Play,
  Sliders,
  Crosshair,
  Moon,
  Flame,
  Cpu,
  ShieldCheck,
  Radio,
  Layers,
  Eye,
  Sparkles,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

const TARGET_CARDS = [
  { id: 'orion', code: 'M42', name: 'Orion Nebula', desc: 'H-alpha & OIII emission field' },
  { id: 'andromeda', code: 'M31', name: 'Andromeda Core', desc: 'Spiral dust lanes & nucleus' },
  { id: 'cygnus', code: 'NGC 7000', name: 'Cygnus Wall', desc: 'High-contrast ionization front' },
];

export default function EditorialShowcase({
  isCrimson,
  onToggleCrimson,
  onOpenStudio,
  onRunSimulation,
  isConnected,
  telemetry,
}) {
  const [scrubberPct, setScrubberPct] = useState(52);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [opticalLayer, setOpticalLayer] = useState('split'); // 'split' | 'outliers' | 'loupe'
  const [heroMetrics, setHeroMetrics] = useState({ frames: 1, snr: 1.0, fwhm: 2.34, clipped: 0 });
  const [curveBeta, setCurveBeta] = useState(65);
  const [curveTargetBg, setCurveTargetBg] = useState(0.22);
  const [activeCurveMode, setActiveCurveMode] = useState('asinh');
  const [heroSimTarget, setHeroSimTarget] = useState('orion');
  const [mouseLens, setMouseLens] = useState(null);

  const heroCanvasRef = useRef(null);
  const asterismCanvasRef = useRef(null);
  const welfordCanvasRef = useRef(null);
  const scrubberRef = useRef(null);

  const neuralProvider = telemetry?.neuralProvider || 'ONNXRuntime-AVX2';

  // 1. Scroll Reveal IntersectionObserver
  useEffect(() => {
    const nodes = document.querySelectorAll('.reveal-block');
    if (!nodes.length) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
    );

    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);

  // 2. Hero 60fps Celestial Photon Accumulation & Astrometric Lock Canvas
  useEffect(() => {
    const canvas = heroCanvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let rafId = 0;
    let width = 0;
    let height = 0;

    // Deterministic synthetic catalog of 68 field stars
    const stars = Array.from({ length: 68 }, (_, idx) => {
      const seedA = Math.sin(idx * 12.9898 + 1.3) * 43758.5453;
      const seedB = Math.sin(idx * 78.233 + 4.7) * 28471.1231;
      const seedC = Math.sin(idx * 37.719 + 9.1) * 19384.7721;
      const rx = seedA - Math.floor(seedA);
      const ry = seedB - Math.floor(seedB);
      const rt = seedC - Math.floor(seedC);
      return {
        nx: 0.08 + rx * 0.84,
        ny: 0.08 + ry * 0.84,
        mag: 0.35 + rt * 0.65,
        radius: 1.0 + rt * 2.1,
        hue: rt > 0.65 ? '#A9C8FF' : rt > 0.3 ? '#F4F3EF' : '#E5A93C',
      };
    });

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = parent.clientWidth;
      height = parent.clientHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    let lastMetricUpdate = 0;
    const startTime = performance.now();

    const draw = (now) => {
      const t = (now - startTime) * 0.001;
      const cycle = (t * 0.55) % 64.0;
      const frameIdx = Math.max(1, Math.floor(cycle) + 1);
      const snr = Math.sqrt(frameIdx);
      const fwhm = Math.max(1.62, 2.48 - 0.11 * Math.log1p(frameIdx));
      const phase = cycle - Math.floor(cycle);

      if (now - lastMetricUpdate > 160) {
        lastMetricUpdate = now;
        const satActive = frameIdx % 5 === 3;
        setHeroMetrics({
          frames: frameIdx,
          snr: Number(snr.toFixed(2)),
          fwhm: Number(fwhm.toFixed(2)),
          clipped: satActive ? 418 : 0,
        });
      }

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      // Subtle atmospheric nebula core glow whose visibility grows with stacked SNR
      const clarity = Math.min(1.0, Math.sqrt(frameIdx) / 6.5);
      const cx = width * 0.54;
      const cy = height * 0.52;
      const radGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.max(width, height) * 0.42);
      if (isCrimson) {
        radGrad.addColorStop(0, `rgba(217, 56, 41, ${0.26 * clarity})`);
        radGrad.addColorStop(0.45, `rgba(150, 24, 18, ${0.14 * clarity})`);
        radGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        radGrad.addColorStop(0, `rgba(56, 178, 172, ${0.24 * clarity})`);
        radGrad.addColorStop(0.38, `rgba(217, 56, 41, ${0.18 * clarity})`);
        radGrad.addColorStop(0.72, `rgba(229, 169, 60, ${0.06 * clarity})`);
        radGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      }
      ctx.fillStyle = radGrad;
      ctx.fillRect(0, 0, width, height);

      // Astrometric triangle lock lines pulsing on new frame ingestion
      const lockAlpha = phase < 0.45 ? (1.0 - phase / 0.45) * 0.52 : 0.08;
      ctx.strokeStyle = isCrimson
        ? `rgba(239, 68, 68, ${lockAlpha})`
        : `rgba(229, 169, 60, ${lockAlpha})`;
      ctx.lineWidth = 0.85;
      const triIndices = [
        [2, 9, 17],
        [17, 25, 34],
        [9, 28, 41],
      ];
      triIndices.forEach(([a, b, c]) => {
        const s1 = stars[a];
        const s2 = stars[b];
        const s3 = stars[c];
        ctx.beginPath();
        ctx.moveTo(s1.nx * width, s1.ny * height);
        ctx.lineTo(s2.nx * width, s2.ny * height);
        ctx.lineTo(s3.nx * width, s3.ny * height);
        ctx.closePath();
        ctx.stroke();
      });

      // Render stars with subtle twinkling dampened as SNR climbs
      const jitterScale = Math.max(0.15, 1.0 / Math.sqrt(frameIdx));
      stars.forEach((s, i) => {
        const sx = s.nx * width;
        const sy = s.ny * height;
        const pulse = 1.0 + 0.14 * jitterScale * Math.sin(t * 3.1 + i * 1.7);
        const r = s.radius * pulse;

        const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, r * 4.2);
        const color = isCrimson ? '#ef4444' : s.hue;
        glow.addColorStop(0, color);
        glow.addColorStop(0.28, color + '99');
        glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(sx, sy, r * 4.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = isCrimson ? '#fca5a5' : '#ffffff';
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(0.7, r * 0.48), 0, Math.PI * 2);
        ctx.fill();
      });

      // Periodic satellite streak automatically flagged & masked in crimson/amber
      if (frameIdx % 5 === 3) {
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = isCrimson ? 'rgba(239, 68, 68, 0.85)' : 'rgba(217, 56, 41, 0.88)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(width * 0.12, height * 0.22);
        ctx.lineTo(width * 0.88, height * 0.78);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = isCrimson ? '#fca5a5' : '#E5A93C';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText('2.5σ MASKED STREAK', width * 0.56, height * 0.49);
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [isCrimson]);

  // 3. Stage 01: Live Geometric Triangle Asterism Registration Canvas
  useEffect(() => {
    const canvas = asterismCanvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let rafId = 0;
    const start = performance.now();

    const basePts = [
      [68, 52],
      [148, 38],
      [226, 78],
      [112, 128],
      [195, 146],
      [272, 114],
      [82, 184],
      [246, 190],
    ];

    const render = (now) => {
      const t = (now - start) * 0.001;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#060709';
      ctx.fillRect(0, 0, w, h);

      // Oscillating mount drift converging to zero as RANSAC solves H
      const cycle = t % 4.0;
      const lockProgress = Math.min(1.0, Math.max(0.0, (cycle - 0.6) / 1.4));
      const ease = 1.0 - Math.pow(1.0 - lockProgress, 3);
      const driftX = (1.0 - ease) * 26.0 * Math.cos(t * 0.8);
      const driftY = (1.0 - ease) * -16.0 * Math.sin(t * 0.8);
      const rot = (1.0 - ease) * 0.14;

      const transformPt = ([x, y]) => {
        const cx = w / 2;
        const cy = h / 2;
        const dx = x - cx;
        const dy = y - cy;
        return [
          cx + dx * Math.cos(rot) - dy * Math.sin(rot) + driftX,
          cy + dx * Math.sin(rot) + dy * Math.cos(rot) + driftY,
        ];
      };

      const warpedPts = basePts.map(transformPt);

      // Reference triangle asterism (amber or crimson)
      ctx.strokeStyle = isCrimson ? 'rgba(217, 56, 41, 0.35)' : 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(basePts[0][0], basePts[0][1]);
      ctx.lineTo(basePts[2][0], basePts[2][1]);
      ctx.lineTo(basePts[4][0], basePts[4][1]);
      ctx.closePath();
      ctx.stroke();

      // Incoming frame triangle asterism
      ctx.strokeStyle = isCrimson ? 'rgba(239, 68, 68, 0.85)' : 'rgba(229, 169, 60, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(warpedPts[0][0], warpedPts[0][1]);
      ctx.lineTo(warpedPts[2][0], warpedPts[2][1]);
      ctx.lineTo(warpedPts[4][0], warpedPts[4][1]);
      ctx.closePath();
      ctx.stroke();

      // Correspondence vectors
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = isCrimson ? 'rgba(239, 68, 68, 0.4)' : 'rgba(56, 178, 172, 0.55)';
      basePts.forEach((bp, idx) => {
        const wp = warpedPts[idx];
        ctx.beginPath();
        ctx.moveTo(bp[0], bp[1]);
        ctx.lineTo(wp[0], wp[1]);
        ctx.stroke();
      });
      ctx.setLineDash([]);

      // Draw star centroids
      basePts.forEach(([x, y]) => {
        ctx.fillStyle = 'rgba(244, 243, 239, 0.45)';
        ctx.beginPath();
        ctx.arc(x, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      });

      warpedPts.forEach(([x, y]) => {
        ctx.fillStyle = isCrimson ? '#ef4444' : '#E5A93C';
        ctx.beginPath();
        ctx.arc(x, y, 3.0, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.fillStyle = isCrimson ? '#ef4444' : '#8C9099';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(ease > 0.96 ? 'RANSAC INLIERS: 8/8 LOCKED' : 'SOLVING cKDTree HASH...', 14, h - 14);

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [isCrimson]);

  // 4. Stage 02: Animated West-Welford Variance Decay & Constant <200MB RAM Strip Chart
  useEffect(() => {
    const canvas = welfordCanvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let rafId = 0;
    const start = performance.now();

    const render = (now) => {
      const t = (now - start) * 0.001;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#060709';
      ctx.fillRect(0, 0, w, h);

      const maxN = 100;
      const activeN = Math.max(2, Math.floor((t * 14) % maxN) + 1);
      const padL = 16;
      const padR = 16;
      const padT = 22;
      const padB = 28;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      // Constant RAM ceiling line (<200MB)
      const ramY = padT + plotH * 0.76;
      ctx.strokeStyle = isCrimson ? 'rgba(217, 56, 41, 0.45)' : 'rgba(56, 178, 172, 0.5)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, ramY);
      ctx.lineTo(padL + plotW * (activeN / maxN), ramY);
      ctx.stroke();
      ctx.setLineDash([]);

      // 1 / sqrt(N) noise decay curve
      ctx.strokeStyle = isCrimson ? '#ef4444' : '#E5A93C';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 1; i <= activeN; i++) {
        const px = padL + (i / maxN) * plotW;
        const normNoise = 1.0 / Math.sqrt(i);
        const py = padT + (1.0 - normNoise) * (plotH * 0.72);
        if (i === 1) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      ctx.fillStyle = isCrimson ? '#fca5a5' : '#F4F3EF';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(`N=${activeN} FRAMES   SNR GAIN: +${Math.sqrt(activeN).toFixed(2)}x`, 16, 15);
      ctx.fillStyle = isCrimson ? '#b91c1c' : '#38B2AC';
      ctx.fillText('RAM FOOTPRINT: 14.2 MB FLAT O(1)', 16, h - 10);

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [isCrimson]);

  // Optical Curtain Scrubber Pointer Handling
  const updateScrubberFromClientX = useCallback((clientX) => {
    const el = scrubberRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    setScrubberPct(Math.max(4, Math.min(96, pct)));
  }, []);

  // Build SVG path for interactive MTF vs Lupton Arcsinh Transfer Curve Plotter
  const buildCurvePath = () => {
    const pts = [];
    const w = 300;
    const h = 150;
    const samples = 60;
    const c0 = 0.04;
    const target = Math.max(0.05, Math.min(0.6, curveTargetBg));
    const med = 0.085;
    const xMed = Math.max(0.001, Math.min(0.99, (med - c0) / (1.0 - c0)));
    const denom = xMed * (1.0 - 2.0 * target) + target;
    const m = Math.max(0.001, Math.min(0.999, (xMed * (1.0 - target)) / denom));

    for (let i = 0; i <= samples; i++) {
      const x = i / samples;
      let y = x;
      if (activeCurveMode === 'mtf') {
        const xn = Math.max(0, Math.min(1, (x - c0) / (1.0 - c0)));
        y = ((m - 1.0) * xn) / ((2.0 * m - 1.0) * xn - m);
      } else if (activeCurveMode === 'asinh') {
        const xn = Math.max(0, Math.min(1, (x - c0) / (1.0 - c0)));
        const beta = Math.max(2, curveBeta);
        y = Math.asinh(beta * xn) / Math.asinh(beta);
      }
      y = Math.max(0, Math.min(1, y));
      const sx = x * w;
      const sy = h - y * h;
      pts.push(`${i === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    return pts.join(' ');
  };

  return (
    <div
      className={`relative min-h-screen w-full overflow-x-hidden ${
        isCrimson ? 'theme-crimson bg-black text-red-500' : 'bg-black text-[#F4F3EF]'
      }`}
    >
      {/* Subtle Optical Sensor Film Grain */}
      <div className="fixed inset-0 sensor-grain-overlay z-10 pointer-events-none" />

      {/* Top Precision Navigation Bar */}
      <header className="sticky top-0 z-50 border-b border-white/[0.07] bg-black/80 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <a href="#top" className="flex items-center gap-3 group">
            <svg
              className={`w-6 h-6 transition-transform duration-500 group-hover:rotate-45 ${
                isCrimson ? 'text-red-500' : 'text-[#E5A93C]'
              }`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="3" />
              <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
            </svg>
            <div className="flex items-baseline gap-2.5">
              <span className="font-instrument text-sm font-semibold tracking-[0.18em] uppercase">
                ASTROLINK
              </span>
              <span className="label-micro opacity-45 hidden sm:inline">REV 3.0 // NEURAL</span>
            </div>
          </a>

          <nav aria-label="Primary Navigation" className="hidden md:flex items-center gap-7 text-xs tracking-wide opacity-75">
            <a href="#optical-proof" className="hover:opacity-100 transition-opacity">Optical Proof</a>
            <a href="#pipeline" className="hover:opacity-100 transition-opacity">Pipeline</a>
            <a href="#neural-engine" className="hover:opacity-100 transition-opacity">Neural Engine</a>
            <a href="#field-spec" className="hover:opacity-100 transition-opacity">Field Spec</a>
          </nav>

          <div className="flex items-center gap-2.5">
            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full border border-white/[0.08] bg-white/[0.02]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isConnected
                    ? isCrimson
                      ? 'bg-red-500'
                      : 'bg-[#38B2AC]'
                    : 'bg-amber-500/70'
                }`}
              />
              <span className="label-micro opacity-70">
                {isConnected ? neuralProvider : 'LINKING ENGINE'}
              </span>
            </div>

            <button
              id="nav-toggle-crimson"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onToggleCrimson();
              }}
              className={`h-9 w-9 rounded-full border flex items-center justify-center transition-all active:scale-95 ${
                isCrimson
                  ? 'bg-red-600 text-black border-red-500'
                  : 'border-white/10 hover:border-white/25 text-[#8C9099] hover:text-[#F4F3EF]'
              }`}
              title="Toggle 656nm Crimson Night Vision"
            >
              {isCrimson ? <Flame className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            <button
              id="nav-open-studio"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onOpenStudio();
              }}
              className={`h-9 px-4 rounded-full text-xs font-medium tracking-wide flex items-center gap-2 transition-all active:scale-95 ${
                isCrimson
                  ? 'bg-red-600 text-black hover:bg-red-500'
                  : 'bg-[#F4F3EF] text-black hover:bg-white'
              }`}
            >
              <span>Open Studio</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* HERO SECTION */}
        <section className="relative max-w-7xl mx-auto px-5 sm:px-8 pt-14 pb-20 lg:pt-20 lg:pb-28">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-6 space-y-7 z-20">
              <div className="label-micro opacity-60 tracking-[0.16em]">
                {neuralProvider} · SUB-PIXEL ASTERISM LOCK · WEST-WELFORD O(1)
              </div>

              <h1 className="font-serif-display text-4xl sm:text-6xl lg:text-[4.25rem] leading-[1.03] font-normal text-balance">
                Sub-arcsecond deep-sky stacking, accelerated on silicon.
              </h1>

              <p className="text-sm sm:text-base leading-relaxed opacity-70 max-w-xl font-light">
                AstroLink fuses cached geometric triangle registration, photometric quality-weighted
                streaming accumulation under 200 MB RAM, and an ONNX Runtime Starlet wavelet neural
                engine — turning raw sub-exposures into clean 16-bit and 32-bit FITS masters in real time.
              </p>

              {/* Target Preset Selector for Immediate Live Simulation */}
              <div className="flex flex-wrap gap-2 pt-1">
                {TARGET_CARDS.map((t) => (
                  <button
                    key={t.id}
                    id={`hero-select-${t.id}`}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick();
                      setHeroSimTarget(t.id);
                    }}
                    className={`px-3 py-1.5 rounded-lg border text-left transition-all ${
                      heroSimTarget === t.id
                        ? isCrimson
                          ? 'border-red-500 bg-red-950/40 text-red-300'
                          : 'border-[#E5A93C]/60 bg-[#E5A93C]/10 text-[#F4F3EF]'
                        : 'border-white/[0.08] bg-white/[0.02] opacity-65 hover:opacity-100'
                    }`}
                  >
                    <span className="font-instrument text-[10px] font-semibold mr-1.5">{t.code}</span>
                    <span className="text-xs">{t.name}</span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3.5 pt-2">
                <button
                  id="hero-launch-studio"
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    onOpenStudio();
                  }}
                  className={`h-12 px-6 rounded-full text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2.5 transition-all active:scale-95 ${
                    isCrimson
                      ? 'bg-red-600 text-black hover:bg-red-500'
                      : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
                  }`}
                >
                  <Sliders className="w-4 h-4" />
                  <span>Launch Observatory Studio</span>
                </button>

                <button
                  id="hero-run-simulation"
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    onRunSimulation(heroSimTarget);
                  }}
                  className="h-12 px-6 rounded-full border border-white/15 hover:border-white/35 bg-white/[0.03] hover:bg-white/[0.06] text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2.5 transition-all active:scale-95"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Run Live {heroSimTarget.toUpperCase()} Simulation</span>
                </button>
              </div>
            </div>

            {/* Interactive 60fps Celestial Accumulation Viewport */}
            <div className="lg:col-span-6 relative z-20">
              <div
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setMouseLens({
                    x: ((e.clientX - rect.left) / rect.width) * 100,
                    y: ((e.clientY - rect.top) / rect.height) * 100,
                  });
                }}
                onMouseLeave={() => setMouseLens(null)}
                className="relative aspect-[4/3] w-full rounded-2xl overflow-hidden border border-white/[0.1] bg-black shadow-2xl"
              >
                <canvas ref={heroCanvasRef} className="w-full h-full block" />

                {/* Interactive Optical Reticle Tracking Cursor */}
                {mouseLens && (
                  <div
                    className="pointer-events-none absolute w-24 h-24 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25 bg-white/[0.02] backdrop-brightness-125 transition-transform duration-75"
                    style={{ left: `${mouseLens.x}%`, top: `${mouseLens.y}%` }}
                  >
                    <div className="absolute inset-x-0 top-1/2 h-px bg-white/20" />
                    <div className="absolute inset-y-0 left-1/2 w-px bg-white/20" />
                  </div>
                )}

                {/* Machined Corner Calibration Readouts */}
                <div className="absolute top-3.5 left-3.5 right-3.5 flex items-center justify-between pointer-events-none">
                  <div className="px-3 py-1.5 rounded-lg bg-black/75 border border-white/10 backdrop-blur-md flex items-center gap-3">
                    <span className="label-micro opacity-60">LIVE ACCUMULATION</span>
                    <span className="font-instrument text-xs font-semibold">
                      {String(heroMetrics.frames).padStart(2, '0')} / 64 SUBS
                    </span>
                  </div>
                  <div className="px-3 py-1.5 rounded-lg bg-black/75 border border-white/10 backdrop-blur-md font-instrument text-[11px]">
                    FWHM <span className={isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}>{heroMetrics.fwhm}px</span>
                  </div>
                </div>

                <div className="absolute bottom-3.5 left-3.5 right-3.5 flex items-center justify-between pointer-events-none">
                  <div className="px-3 py-1.5 rounded-lg bg-black/75 border border-white/10 backdrop-blur-md font-instrument text-[11px]">
                    SNR GAIN <span className={isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}>+{heroMetrics.snr}x</span>
                  </div>
                  <div className="px-3 py-1.5 rounded-lg bg-black/75 border border-white/10 backdrop-blur-md font-instrument text-[11px]">
                    {heroMetrics.clipped > 0
                      ? `SAT TRAIL CLIPPED: ${heroMetrics.clipped} PX`
                      : 'STARLET WAVELET ONNX ACTIVE'}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 2: INTERACTIVE MULTIMEDIA OPTICAL CURTAIN SCRUBBER */}
        <section id="optical-proof" className="reveal-block max-w-7xl mx-auto px-5 sm:px-8 py-20 border-t border-white/[0.06]">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 mb-10">
            <div className="space-y-2.5 max-w-2xl">
              <div className="label-micro opacity-55">00 / EMPIRICAL SIGNAL RECOVERY</div>
              <h2 className="font-serif-display text-3xl sm:text-5xl leading-tight">
                Raw high-ISO sub-exposure versus neural-stacked master.
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {[
                { id: 'split', label: 'Optical Split', icon: Eye },
                { id: 'outliers', label: 'Highlight Clipped Streak', icon: Sparkles },
                { id: 'loupe', label: 'Inspect Core 3x', icon: Crosshair },
              ].map((mode) => {
                const Icon = mode.icon;
                return (
                  <button
                    key={mode.id}
                    id={`proof-mode-${mode.id}`}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick();
                      setOpticalLayer(mode.id);
                    }}
                    className={`h-9 px-3.5 rounded-full border text-xs font-medium flex items-center gap-1.5 transition-all ${
                      opticalLayer === mode.id
                        ? isCrimson
                          ? 'bg-red-600 text-black border-red-500'
                          : 'bg-[#F4F3EF] text-black border-white'
                        : 'border-white/10 bg-white/[0.02] opacity-70 hover:opacity-100'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{mode.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Interactive Draggable Curtain */}
          <div
            id="optical-scrubber"
            ref={scrubberRef}
            onPointerDown={(e) => {
              setIsScrubbing(true);
              updateScrubberFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (isScrubbing) updateScrubberFromClientX(e.clientX);
            }}
            onPointerUp={() => setIsScrubbing(false)}
            onPointerCancel={() => setIsScrubbing(false)}
            onPointerLeave={() => setIsScrubbing(false)}
            className="relative aspect-[16/9] w-full rounded-2xl overflow-hidden border border-white/[0.1] bg-black select-none cursor-ew-resize"
          >
            {/* Right Side: Clean Master Stack */}
            <img
              src="/media/orion_master.jpg"
              alt="AstroLink 64-frame neural stacked master of the Orion Nebula"
              draggable={false}
              className={`absolute inset-0 w-full h-full object-cover transition-transform duration-700 ${
                opticalLayer === 'loupe' ? 'scale-[2.2] origin-center' : 'scale-100'
              }`}
            />

            {/* Left Clipped Layer: Single Raw Sub-Exposure */}
            <div
              className="absolute inset-0 overflow-hidden"
              style={{ clipPath: `inset(0 ${100 - scrubberPct}% 0 0)` }}
            >
              <img
                src="/media/orion_raw_sub.jpg"
                alt="Single uncalibrated 15s ISO 3200 raw exposure with light pollution and satellite trail"
                draggable={false}
                className={`w-full h-full object-cover transition-transform duration-700 ${
                  opticalLayer === 'loupe' ? 'scale-[2.2] origin-center' : 'scale-100'
                }`}
              />
            </div>

            {/* Optional Satellite Streak Diagnostic Overlay */}
            {opticalLayer === 'outliers' && (
              <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 1600 900" preserveAspectRatio="none">
                <line
                  x1="0"
                  y1="100"
                  x2="1600"
                  y2="715"
                  stroke={isCrimson ? '#ef4444' : '#E5A93C'}
                  strokeWidth="6"
                  strokeDasharray="14 8"
                  opacity="0.88"
                />
              </svg>
            )}

            {/* Machined Vertical Divider Handle */}
            <div
              className="absolute inset-y-0 w-px bg-white/80 pointer-events-none"
              style={{ left: `${scrubberPct}%` }}
            >
              <div
                className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-full border flex items-center justify-center shadow-2xl ${
                  isCrimson
                    ? 'bg-black border-red-500 text-red-400'
                    : 'bg-black/90 border-white/40 text-[#F4F3EF]'
                }`}
              >
                <span className="font-instrument text-[10px]">↔</span>
              </div>
            </div>

            {/* Clean Telemetry Corner Labels */}
            <div className="absolute top-4 left-4 px-3 py-1.5 rounded-lg bg-black/80 border border-white/10 backdrop-blur-md pointer-events-none">
              <div className="label-micro opacity-60">SINGLE 15S SUB · RAW</div>
              <div className="font-instrument text-xs">ISO 3200 · SKYGLOW + TRAIL</div>
            </div>

            <div className="absolute top-4 right-4 px-3 py-1.5 rounded-lg bg-black/80 border border-white/10 backdrop-blur-md text-right pointer-events-none">
              <div className="label-micro opacity-60">64-FRAME ASTRONET MASTER</div>
              <div className="font-instrument text-xs text-[#E5A93C]">+8.0x SNR · 2.5σ CLIPPED</div>
            </div>
          </div>
        </section>

        {/* SECTION 3: 4-STAGE SCROLL-CHOREOGRAPHED PIPELINE ARCHITECTURE */}
        <section id="pipeline" className="max-w-7xl mx-auto px-5 sm:px-8 py-20 border-t border-white/[0.06] space-y-24">
          <div className="reveal-block max-w-2xl space-y-2.5">
            <div className="label-micro opacity-55">DETERMINISTIC ASTROPHYSICS PIPELINE</div>
            <h2 className="font-serif-display text-3xl sm:text-5xl leading-tight">
              Four surgical stages between photons and FITS.
            </h2>
          </div>

          {/* Stage 01 & 02 Asymmetric Editorial Grid */}
          <div className="reveal-block grid grid-cols-1 lg:grid-cols-2 gap-10">
            <article className="instrument-card rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6">
              <div className="space-y-3">
                <div className="label-micro opacity-55">01 / GEOMETRIC ASTERISM REGISTRATION</div>
                <h3 className="font-serif-display text-2xl sm:text-3xl">
                  Scale & rotation-invariant star triangles with cKDTree caching.
                </h3>
                <p className="text-sm opacity-70 leading-relaxed">
                  Sub-pixel flux centroids build a sorted triangle ratio index cached once on Frame 1.
                  Subsequent subframes solve 3×3 RANSAC homographies in milliseconds, falling back to
                  ORB descriptors if needed and resampling via non-ringing Lanczos-4 kernels.
                </p>
              </div>
              <div className="rounded-xl overflow-hidden border border-white/[0.08] bg-[#060709]">
                <canvas ref={asterismCanvasRef} width={340} height={210} className="w-full h-52 block" />
              </div>
            </article>

            <article className="instrument-card rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6">
              <div className="space-y-3">
                <div className="label-micro opacity-55">02 / WEST-WELFORD WEIGHTED ACCUMULATION</div>
                <h3 className="font-serif-display text-2xl sm:text-3xl">
                  Photometric quality weighting in flat O(1) memory under 200 MB.
                </h3>
                <p className="text-sm opacity-70 leading-relaxed">
                  Every accepted subframe receives an inverse-variance photometric weight driven by
                  sharpness, sky sigma, and star completeness. Luminance-coherent 2.5σ clipping rejects
                  cosmic rays and masked satellite streaks across all RGB channels together.
                </p>
              </div>
              <div className="rounded-xl overflow-hidden border border-white/[0.08] bg-[#060709]">
                <canvas ref={welfordCanvasRef} width={340} height={210} className="w-full h-52 block" />
              </div>
            </article>
          </div>

          {/* Stage 03: AstroNet Neural Engine + Interactive Transfer Curve Plotter */}
          <div id="neural-engine" className="reveal-block grid grid-cols-1 lg:grid-cols-12 gap-10 items-center pt-6">
            <div className="lg:col-span-6 space-y-6">
              <div className="label-micro opacity-55">03 / ASTRONET WAVELET NEURAL ENGINE & PSF DECONVOLUTION</div>
              <h3 className="font-serif-display text-3xl sm:text-4xl leading-tight">
                Zero hallucinated stars. Hardware-accelerated Starlet denoising & empirical deconvolution.
              </h3>
              <p className="text-sm opacity-70 leading-relaxed">
                Compiled directly to an ONNX Runtime computational graph ({neuralProvider}), AstroNet
                decomposes each linear channel across three B3-spline Starlet scales and applies
                noise-adaptive Garrote shrinkage before optional SNR-damped Richardson-Lucy PSF sharpening.
              </p>

              {/* Interactive Live MTF vs Arcsinh Transfer Curve Plotter */}
              <div className="instrument-panel rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="label-micro opacity-70">LIVE TRANSFER CURVE SIMULATOR</span>
                  <div className="flex gap-1.5">
                    {['asinh', 'mtf', 'linear'].map((m) => (
                      <button
                        key={m}
                        id={`curve-mode-${m}`}
                        type="button"
                        onClick={() => {
                          soundEngine.playClick();
                          setActiveCurveMode(m);
                        }}
                        className={`px-2.5 py-1 rounded-md font-instrument text-[10px] uppercase border transition-all ${
                          activeCurveMode === m
                            ? isCrimson
                              ? 'bg-red-600 text-black border-red-500'
                              : 'bg-[#E5A93C] text-black border-[#E5A93C]'
                            : 'border-white/10 opacity-60 hover:opacity-100'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <svg viewBox="0 0 300 150" className="w-full h-36 rounded-xl bg-black/70 border border-white/[0.06] overflow-visible">
                  <line x1="0" y1="150" x2="300" y2="0" stroke="rgba(255,255,255,0.1)" strokeDasharray="4 4" />
                  <path
                    d={buildCurvePath()}
                    fill="none"
                    stroke={isCrimson ? '#ef4444' : '#E5A93C'}
                    strokeWidth="2.4"
                  />
                </svg>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="flex justify-between font-instrument text-[10px] mb-1.5 opacity-75">
                      <span>SKY PEDESTAL</span>
                      <span>{(curveTargetBg * 100).toFixed(0)}%</span>
                    </div>
                    <input
                      type="range"
                      min="0.10"
                      max="0.45"
                      step="0.01"
                      value={curveTargetBg}
                      onChange={(e) => setCurveTargetBg(Number(e.target.value))}
                      className="precision-slider"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between font-instrument text-[10px] mb-1.5 opacity-75">
                      <span>ARCSINH BETA</span>
                      <span>{curveBeta}</span>
                    </div>
                    <input
                      type="range"
                      min="5"
                      max="250"
                      step="5"
                      value={curveBeta}
                      onChange={(e) => setCurveBeta(Number(e.target.value))}
                      className="precision-slider"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative rounded-2xl overflow-hidden border border-white/[0.1] bg-black">
                <img
                  src="/media/andromeda_master.jpg"
                  alt="Andromeda M31 deep-sky stack showing crisp dark dust lanes and golden galactic core"
                  className="w-full h-auto block object-cover"
                />
                <div className="p-4 border-t border-white/[0.07] bg-black/85 flex items-center justify-between text-xs font-instrument">
                  <span className="opacity-65">M31 // EMPIRICAL PSF + SCNR + STARLET DENOISE</span>
                  <span className={isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}>ZERO COLOR FRINGE</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 4: ZERO-CLOUD FIELD STATION SPECIFICATION LEDGER */}
        <section id="field-spec" className="reveal-block max-w-7xl mx-auto px-5 sm:px-8 py-20 border-t border-white/[0.06]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12">
            <div className="lg:col-span-5 space-y-4">
              <div className="label-micro opacity-55">04 / ZERO-CLOUD FIELD STATION ARCHITECTURE</div>
              <h2 className="font-serif-display text-3xl sm:text-5xl leading-tight">
                Engineered for freezing Bortle 1 observing nights.
              </h2>
              <p className="text-sm opacity-70 leading-relaxed">
                Zero external network calls required. Dedicated USB DSLR/Mirrorless PTP capture via
                libgphoto2, hot-folder ingestion from N.I.N.A./ASIAIR/SD cards, captive-portal
                hotspot bypass for iOS & Android tablets, and offline Ed25519 cryptographic licensing.
              </p>
            </div>

            <div className="lg:col-span-7 divide-y divide-white/[0.07] border-y border-white/[0.07]">
              {[
                {
                  icon: Cpu,
                  label: 'ACCELERATOR BACKEND',
                  value: `${neuralProvider} · CoreML / CUDA / OpenVINO / AVX2`,
                },
                {
                  icon: Layers,
                  label: 'INGESTION & MASTER EXPORT',
                  value: 'FITS, CR2, CR3, NEF, ARW, DNG, 16-bit TIFF, 32-bit FITS',
                },
                {
                  icon: Radio,
                  label: 'WIRELESS HOTSPOT PROTOCOL',
                  value: 'HTTP 204 Captive Bypass (iOS/Android/Windows) · astrolink.local:8080',
                },
                {
                  icon: ShieldCheck,
                  label: 'OFFLINE VERIFICATION',
                  value: 'Asymmetric Ed25519 Signature Verification · Zero Telemetry Pings',
                },
              ].map((row) => {
                const Icon = row.icon;
                return (
                  <div key={row.label} className="py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <Icon className={`w-4 h-4 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
                      <span className="label-micro opacity-60">{row.label}</span>
                    </div>
                    <span className="font-instrument text-xs sm:text-sm opacity-90">{row.value}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Closing CTA */}
          <div className="mt-16 pt-12 border-t border-white/[0.06] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
            <div>
              <h3 className="font-serif-display text-2xl sm:text-3xl">Ready to inspect real photons?</h3>
              <p className="text-xs opacity-60 mt-1">
                Drop RAW/FITS subframes or run an interactive deep-sky stacking burst inside the Observatory Studio.
              </p>
            </div>
            <button
              id="footer-open-studio"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onOpenStudio();
              }}
              className={`h-12 px-7 rounded-full text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2 transition-all active:scale-95 ${
                isCrimson
                  ? 'bg-red-600 text-black hover:bg-red-500'
                  : 'bg-[#F4F3EF] text-black hover:bg-white'
              }`}
            >
              <span>Enter Observatory Studio</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
