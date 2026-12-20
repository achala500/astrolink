import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Cloud,
  Compass,
  Cpu,
  Flame,
  FolderOpen,
  Layers,
  Moon,
  Radio,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { BRIGHT_STARS, CONSTELLATIONS, DEEP_SKY_CATALOG } from '../data/astroCatalog';
import {
  bvToHexColor,
  formatRaHours,
  getMoonState,
  getPlanetPositions,
  getSunEquatorial,
  julianDate,
  lstDegrees,
  raDecToAltAz,
} from '../utils/astronomy';
import { soundEngine } from '../utils/audio';

const STAR_MAP = Object.fromEntries(BRIGHT_STARS.map((s) => [s.id, s]));

export default function EditorialShowcase({
  isCrimson,
  onToggleCrimson,
  onOpenStudio,
  onOpenSkyMap,
  onOpenPhoneCamera,
  isConnected,
  isStandalone,
  gpsCoords,
  telemetry,
}) {
  const [utcNow, setUtcNow] = useState(() => new Date());
  const [curveBeta, setCurveBeta] = useState(65);
  const [curveTargetBg, setCurveTargetBg] = useState(0.22);
  const [activeCurveMode, setActiveCurveMode] = useState('asinh');
  const [mouseLens, setMouseLens] = useState(null);

  const heroCanvasRef = useRef(null);

  const siteLat = gpsCoords?.lat ?? 34.0522;
  const siteLon = gpsCoords?.lon ?? -118.2437;
  const engineLabel = telemetry?.neuralProvider || (isStandalone ? 'On-Device Browser Engine' : 'ONNXRuntime');

  // Update real clock every 5 seconds for live sidereal time & real horizon positions
  useEffect(() => {
    const id = setInterval(() => setUtcNow(new Date()), 5000);
    return () => clearInterval(id);
  }, []);

  // Scroll Reveal IntersectionObserver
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

  const liveSkySummary = useMemo(() => {
    const jd = julianDate(utcNow);
    const lstHours = lstDegrees(jd, siteLon) / 15.0;
    const moon = getMoonState(utcNow, siteLat, siteLon);
    const sunEq = getSunEquatorial(utcNow);
    const sunHz = raDecToAltAz(sunEq.raHours, sunEq.decDeg, siteLat, siteLon, utcNow);
    const planets = getPlanetPositions(utcNow).map((p) => ({
      ...p,
      ...raDecToAltAz(p.ra, p.dec, siteLat, siteLon, utcNow),
    }));

    const topTargets = DEEP_SKY_CATALOG.map((obj) => ({
      ...obj,
      ...raDecToAltAz(obj.ra, obj.dec, siteLat, siteLon, utcNow),
    }))
      .filter((t) => t.altDeg >= 20)
      .sort((a, b) => b.altDeg - a.altDeg)
      .slice(0, 6);

    return {
      lstStr: formatRaHours(lstHours),
      utcStr: utcNow.toISOString().slice(11, 16) + ' UTC',
      moon,
      sunAlt: Number(sunHz.altDeg.toFixed(1)),
      planets,
      topTargets,
      skyState: sunHz.altDeg < -18 ? 'ASTRONOMICAL DARK' : sunHz.altDeg < 0 ? 'TWILIGHT' : 'DAYLIGHT',
    };
  }, [utcNow, siteLat, siteLon]);

  // Real-Time J2000 Zenith Sky Dome Canvas (Zero Synthetic Counters)
  useEffect(() => {
    const canvas = heroCanvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let rafId = 0;
    let width = 0;
    let height = 0;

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

    const projectZenith = (altDeg, azDeg, driftAngle) => {
      if (altDeg < 0) return null;
      const rMax = Math.min(width, height) * 0.44;
      const r = rMax * ((90.0 - altDeg) / 90.0);
      const azRad = ((azDeg + driftAngle) * Math.PI) / 180.0;
      return {
        x: width / 2 + r * Math.sin(azRad),
        y: height / 2 - r * Math.cos(azRad),
      };
    };

    const draw = (now) => {
      // Gentle slow equatorial orientation breathe (<1 deg) for optical feel while keeping real coordinates
      const slowPanDeg = Math.sin(now * 0.00018) * 1.2;

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2;
      const rMax = Math.min(width, height) * 0.44;

      // Sky Dome Rim Gradient
      const domeGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, rMax);
      domeGrad.addColorStop(0, isCrimson ? 'rgba(55, 6, 6, 0.25)' : 'rgba(14, 24, 38, 0.42)');
      domeGrad.addColorStop(0.85, 'rgba(5, 8, 12, 0.22)');
      domeGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = domeGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, rMax, 0, Math.PI * 2);
      ctx.fill();

      // Horizon & Altitude Circles
      [1, 0.66, 0.33].forEach((f, idx) => {
        ctx.strokeStyle =
          idx === 0
            ? isCrimson
              ? 'rgba(239, 68, 68, 0.45)'
              : 'rgba(56, 178, 172, 0.35)'
            : 'rgba(255, 255, 255, 0.06)';
        ctx.lineWidth = idx === 0 ? 1.3 : 0.7;
        ctx.beginPath();
        ctx.arc(cx, cy, rMax * f, 0, Math.PI * 2);
        ctx.stroke();
      });

      // Cardinal Letters on Real Horizon
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillStyle = isCrimson ? '#ef4444' : '#38B2AC';
      [
        ['N', 0],
        ['E', 90],
        ['S', 180],
        ['W', 270],
      ].forEach(([lbl, az]) => {
        const p = projectZenith(4, az, slowPanDeg);
        if (p) ctx.fillText(lbl, p.x - 3, p.y + 3);
      });

      // Constellation Lines Currently Above Horizon
      ctx.strokeStyle = isCrimson ? 'rgba(239, 68, 68, 0.24)' : 'rgba(140, 144, 153, 0.28)';
      ctx.lineWidth = 0.9;
      for (const con of CONSTELLATIONS) {
        for (const [idA, idB] of con.lines) {
          const sA = STAR_MAP[idA];
          const sB = STAR_MAP[idB];
          if (!sA || !sB) continue;
          const hzA = raDecToAltAz(sA.ra, sA.dec, siteLat, siteLon, utcNow);
          const hzB = raDecToAltAz(sB.ra, sB.dec, siteLat, siteLon, utcNow);
          if (hzA.altDeg < 0 || hzB.altDeg < 0) continue;
          const pA = projectZenith(hzA.altDeg, hzA.azDeg, slowPanDeg);
          const pB = projectZenith(hzB.altDeg, hzB.azDeg, slowPanDeg);
          if (pA && pB) {
            ctx.beginPath();
            ctx.moveTo(pA.x, pA.y);
            ctx.lineTo(pB.x, pB.y);
            ctx.stroke();
          }
        }
      }

      // Real Bright Stars Above Horizon
      for (const st of BRIGHT_STARS) {
        const hz = raDecToAltAz(st.ra, st.dec, siteLat, siteLon, utcNow);
        if (hz.altDeg < 0) continue;
        const p = projectZenith(hz.altDeg, hz.azDeg, slowPanDeg);
        if (!p) continue;
        const r = Math.max(1.0, 3.2 - st.mag * 0.65);
        ctx.fillStyle = isCrimson ? '#fca5a5' : bvToHexColor(st.bv);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();

        if (st.mag < 1.1) {
          ctx.fillStyle = 'rgba(244, 243, 239, 0.62)';
          ctx.font = '9px "Inter", sans-serif';
          ctx.fillText(st.name, p.x + r + 3, p.y + 3);
        }
      }

      // Real Deep-Sky Showpieces Above 20 deg
      for (const obj of liveSkySummary.topTargets) {
        const p = projectZenith(obj.altDeg, obj.azDeg, slowPanDeg);
        if (!p) continue;
        ctx.strokeStyle = isCrimson ? '#ef4444' : '#E5A93C';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = isCrimson ? '#fca5a5' : '#E5A93C';
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillText(obj.id, p.x + 7, p.y + 3);
      }

      // Moon if above horizon
      if (liveSkySummary.moon.altDeg > 0) {
        const mp = projectZenith(liveSkySummary.moon.altDeg, liveSkySummary.moon.azDeg, slowPanDeg);
        if (mp) {
          ctx.fillStyle = isCrimson ? '#ef4444' : '#F4F3EF';
          ctx.beginPath();
          ctx.arc(mp.x, mp.y, 5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [isCrimson, utcNow, siteLat, siteLon, liveSkySummary]);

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

  // Detect real browser capabilities honestly
  const browserCaps = useMemo(
    () => ({
      cameraApi: typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
      folderWatch: typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function',
      geolocation: typeof navigator !== 'undefined' && 'geolocation' in navigator,
      compass: typeof window !== 'undefined' && 'ondeviceorientation' in window,
    }),
    []
  );

  return (
    <div
      className={`relative min-h-screen w-full overflow-x-hidden ${
        isCrimson ? 'theme-crimson bg-black text-red-500' : 'bg-black text-[#F4F3EF]'
      }`}
    >
      <div className="fixed inset-0 sensor-grain-overlay z-10 pointer-events-none" />

      {/* Precision Navigation */}
      <header className="sticky top-0 z-50 border-b border-white/[0.07] bg-black/85 backdrop-blur-xl">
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
              <span className="label-micro opacity-45 hidden sm:inline">FIELD OBSERVATORY</span>
            </div>
          </a>

          <nav aria-label="Primary Navigation" className="hidden md:flex items-center gap-7 text-xs tracking-wide opacity-75">
            <button type="button" onClick={onOpenSkyMap} className="hover:opacity-100 transition-opacity">
              Sky Map
            </button>
            <button type="button" onClick={onOpenPhoneCamera} className="hover:opacity-100 transition-opacity">
              Phone Camera
            </button>
            <a href="#math-lab" className="hover:opacity-100 transition-opacity">Math Lab</a>
            <a href="#cloud-host" className="hover:opacity-100 transition-opacity">Cloud & Devices</a>
          </nav>

          <div className="flex items-center gap-2.5">
            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full border border-white/[0.08] bg-white/[0.02]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isConnected || isStandalone ? (isCrimson ? 'bg-red-500' : 'bg-[#38B2AC]') : 'bg-amber-500/70'
                }`}
              />
              <span className="label-micro opacity-70">{engineLabel}</span>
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
        {/* HERO SECTION WITH LIVE ASTRONOMICAL SKY DOME */}
        <section className="relative max-w-7xl mx-auto px-5 sm:px-8 pt-14 pb-20 lg:pt-20 lg:pb-28">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-6 space-y-6 z-20">
              <div className="label-micro opacity-60 tracking-[0.16em]">
                {engineLabel} · {liveSkySummary.utcStr} · LST {liveSkySummary.lstStr}
              </div>

              <h1 className="font-serif-display text-4xl sm:text-6xl lg:text-[4.25rem] leading-[1.03] font-normal text-balance">
                Real-sky astrophotography stacking, from phone lens to 32-bit FITS.
              </h1>

              <p className="text-sm sm:text-base leading-relaxed opacity-70 max-w-xl font-light">
                Align subframes with triangle asterism matching, stack with weighted West-Welford variance under 200 MB RAM, calibrate Darks/Flats/Bias, explore a live 130+ object Sky Map, and polish masters in a plain-language + pro curve editor.
              </p>

              {/* Live Right-Now Sky Highlights (Calculated From J2000 Ephemeris) */}
              {liveSkySummary.topTargets.length > 0 && (
                <div className="p-3.5 rounded-2xl border border-white/[0.08] bg-white/[0.02] space-y-2">
                  <div className="flex items-center justify-between label-micro opacity-60">
                    <span>VISIBLE OVERHEAD NOW ({siteLat.toFixed(1)}°, {siteLon.toFixed(1)}°)</span>
                    <span className="text-[#E5A93C]">MOON {liveSkySummary.moon.illuminationPct}%</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {liveSkySummary.topTargets.slice(0, 4).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          soundEngine.playClick();
                          onOpenSkyMap();
                        }}
                        className="px-2.5 py-1 rounded-lg border border-white/10 bg-black/70 hover:border-[#E5A93C] text-[11px] font-instrument"
                      >
                        <span className="text-[#E5A93C] font-semibold mr-1">{t.id}</span>
                        <span className="opacity-75">{Number(t.altDeg).toFixed(1)}°</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  id="hero-launch-studio"
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    onOpenStudio();
                  }}
                  className={`h-12 px-6 rounded-full text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2 transition-all active:scale-95 ${
                    isCrimson
                      ? 'bg-red-600 text-black hover:bg-red-500'
                      : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
                  }`}
                >
                  <Sliders className="w-4 h-4" />
                  <span>Open Studio & Editor</span>
                </button>

                <button
                  id="hero-open-skymap"
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    onOpenSkyMap();
                  }}
                  className="h-12 px-5 rounded-full border border-white/15 hover:border-white/35 bg-white/[0.03] hover:bg-white/[0.07] text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2 transition-all active:scale-95"
                >
                  <Compass className="w-4 h-4 text-[#38B2AC]" />
                  <span>Live Sky Map</span>
                </button>

                <button
                  id="hero-open-camera"
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    onOpenPhoneCamera();
                  }}
                  className="h-12 px-5 rounded-full border border-white/15 hover:border-white/35 bg-white/[0.03] hover:bg-white/[0.07] text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2 transition-all active:scale-95"
                >
                  <Camera className="w-4 h-4 text-[#E5A93C]" />
                  <span>Phone Camera</span>
                </button>
              </div>
            </div>

            {/* Interactive Real-Time Sky Dome Canvas */}
            <div className="lg:col-span-6 relative z-20">
              <button
                id="hero-sky-dome-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  onOpenSkyMap();
                }}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setMouseLens({
                    x: ((e.clientX - rect.left) / rect.width) * 100,
                    y: ((e.clientY - rect.top) / rect.height) * 100,
                  });
                }}
                onMouseLeave={() => setMouseLens(null)}
                className={`relative block text-left aspect-[4/3] w-full rounded-2xl overflow-hidden border border-white/[0.1] bg-black shadow-2xl cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-black ${
                  isCrimson
                    ? 'focus-visible:ring-red-500 hover:border-red-500/60'
                    : 'focus-visible:ring-[#E5A93C] hover:border-white/25'
                }`}
                title="Click to open interactive full-screen Sky Map"
              >
                <span className="sr-only">Open interactive full-screen Sky Map: </span>
                <canvas ref={heroCanvasRef} aria-hidden="true" className="w-full h-full block" />

                {mouseLens && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute block w-24 h-24 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25 bg-white/[0.02]"
                    style={{ left: `${mouseLens.x}%`, top: `${mouseLens.y}%` }}
                  >
                    <span className="absolute inset-x-0 top-1/2 h-px bg-white/20 block" />
                    <span className="absolute inset-y-0 left-1/2 w-px bg-white/20 block" />
                  </span>
                )}

                <span className="absolute top-3.5 left-3.5 right-3.5 flex items-center justify-between pointer-events-none">
                  <span className="px-3 py-1.5 rounded-lg bg-black/80 border border-white/10 backdrop-blur-md flex items-center gap-2.5">
                    <span className="label-micro opacity-60">LIVE EPHEMERIS DOME</span>
                    <span className="font-instrument text-[11px] font-semibold text-[#38B2AC]">
                      {liveSkySummary.skyState}
                    </span>
                  </span>
                  <span className="px-3 py-1.5 rounded-lg bg-black/80 border border-white/10 backdrop-blur-md font-instrument text-[11px]">
                    SUN ALT <span className="text-[#E5A93C]">{liveSkySummary.sunAlt}°</span>
                  </span>
                </span>

                <span className="absolute bottom-3.5 left-3.5 right-3.5 flex items-center justify-between pointer-events-none">
                  <span className="px-3 py-1.5 rounded-lg bg-black/80 border border-white/10 backdrop-blur-md font-instrument text-[11px]">
                    {liveSkySummary.moon.phaseName.toUpperCase()} ({liveSkySummary.moon.illuminationPct}%)
                  </span>
                  <span className="px-3 py-1.5 rounded-lg bg-black/80 border border-white/10 backdrop-blur-md font-instrument text-[11px]">
                    TAP TO EXPLORE 130+ OBJECTS →
                  </span>
                </span>
              </button>
            </div>
          </div>
        </section>

        {/* SECTION 2: MATHEMATICAL TRANSFER CURVES & PLAIN-ENGLISH EDITOR PREVIEW */}
        <section id="math-lab" className="reveal-block max-w-7xl mx-auto px-5 sm:px-8 py-20 border-t border-white/[0.06]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-6 space-y-5">
              <div className="label-micro opacity-55">NON-DESTRUCTIVE PHOTOMETRIC MATH</div>
              <h2 className="font-serif-display text-3xl sm:text-5xl leading-tight">
                Plain-language controls backed by deterministic signal math.
              </h2>
              <p className="text-sm opacity-70 leading-relaxed">
                Switch between everyday sliders like Reveal Faint Details, Sky Darkness, and Shrink Crowded Stars or open the Advanced Lab for 32-bit spline tone curves, Generalized Hyperbolic Stretch, Empirical Richardson-Lucy deconvolution, and Dark/Flat/Bias subtraction.
              </p>

              <div className="grid grid-cols-2 gap-3 pt-2">
                {[
                  { title: 'Real Calibration Bank', desc: 'Master Dark thermal subtraction, Flat vignette division, and Bias pedestal removal.' },
                  { title: 'Undo / Redo + Auto-Fix', desc: 'Instant empirical histogram recipe plus non-destructive before/after comparison.' },
                ].map((c) => (
                  <div key={c.title} className="p-4 rounded-xl border border-white/[0.08] bg-white/[0.02] space-y-1">
                    <div className="text-xs font-semibold text-[#E5A93C]">{c.title}</div>
                    <p className="text-[11px] opacity-65 leading-relaxed">{c.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="instrument-panel rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="label-micro opacity-70">INTERACTIVE TRANSFER EQUATION PLOTTER</span>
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

                <svg viewBox="0 0 300 150" className="w-full h-40 rounded-xl bg-black/75 border border-white/[0.06] overflow-visible">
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
          </div>
        </section>

        {/* SECTION 3: REAL RUNTIME CAPABILITIES & CLOUD HARDWARE BRIDGE */}
        <section id="cloud-host" className="reveal-block max-w-7xl mx-auto px-5 sm:px-8 py-20 border-t border-white/[0.06]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12">
            <div className="lg:col-span-5 space-y-4">
              <div className="label-micro opacity-55">CLOUD & OBSERVATORY HARDWARE MATRIX</div>
              <h2 className="font-serif-display text-3xl sm:text-5xl leading-tight">
                Runs on any phone browser or pairs to your observatory rig.
              </h2>
              <p className="text-sm opacity-70 leading-relaxed">
                Host the lightweight web studio directly on HTTPS cloud or run the Docker / FastAPI ONNX backend on Render, Fly.io, Railway, or a telescope-side Raspberry Pi.
              </p>
            </div>

            <div className="lg:col-span-7 divide-y divide-white/[0.07] border-y border-white/[0.07]">
              {[
                {
                  icon: Camera,
                  label: 'PHONE CAMERA WEBRTC',
                  value: browserCaps.cameraApi ? 'Available in this browser (Rear Lens + ProRAW Import)' : 'Blocked / Unavailable in headless mode — Native File Import ready',
                },
                {
                  icon: FolderOpen,
                  label: 'LIVE FOLDER AUTO-STACK',
                  value: browserCaps.folderWatch ? 'Supported (showDirectoryPicker for N.I.N.A./ASIAIR/DCIM)' : 'Drag & Drop or Python Camera Bridge supported',
                },
                {
                  icon: Radio,
                  label: 'ASCOM ALPACA & INDI',
                  value: 'LAN Probe (:11111 Alpaca / :7624 INDI) + Live Mount GoTo Slew',
                },
                {
                  icon: Cpu,
                  label: 'ACTIVE STACKING ENGINE',
                  value: engineLabel,
                },
                {
                  icon: Layers,
                  label: 'SUPPORTED ASTRONOMY FORMATS',
                  value: 'FITS, CR2, CR3, NEF, ARW, DNG, 16-bit TIFF, JPEG, PNG, WebP',
                },
                {
                  icon: ShieldCheck,
                  label: 'OFFLINE Ed25519 + CLOUD HOSTING',
                  value: 'Asymmetric Offline Verification · GitHub Pages PWA · GHCR Docker Container',
                },
              ].map((row) => {
                const Icon = row.icon;
                return (
                  <div key={row.label} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <Icon className={`w-4 h-4 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
                      <span className="label-micro opacity-60">{row.label}</span>
                    </div>
                    <span className="font-instrument text-xs opacity-90 text-right">{row.value}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-16 pt-12 border-t border-white/[0.06] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
            <div>
              <h3 className="font-serif-display text-2xl sm:text-3xl">Ready for real photons under clear skies?</h3>
              <p className="text-xs opacity-60 mt-1">
                Open the Studio to stack subframes, connect a phone camera via QR, or inspect tonight&apos;s targets on the Sky Map.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                id="footer-open-cloud"
                type="button"
                onClick={onOpenStudio}
                className={`h-12 px-7 rounded-full text-xs font-semibold uppercase tracking-[0.12em] flex items-center gap-2 transition-all active:scale-95 ${
                  isCrimson ? 'bg-red-600 text-black' : 'bg-[#F4F3EF] text-black hover:bg-white'
                }`}
              >
                <Cloud className="w-4 h-4" />
                <span>Enter Observatory Studio</span>
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
