import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Compass,
  Crosshair,
  Clock,
  Flame,
  MapPin,
  Moon,
  Navigation,
  Search,
  Sparkles,
  Sun,
  Telescope,
} from 'lucide-react';
import { BRIGHT_STARS, CONSTELLATIONS, DEEP_SKY_CATALOG } from '../data/astroCatalog';
import {
  angularSeparationDeg,
  bvToHexColor,
  computeAltitudeProfile,
  computeSensorFovDeg,
  formatDecDeg,
  formatRaHours,
  getGalacticPlanePoints,
  getMoonState,
  getPlanetPositions,
  getSunEquatorial,
  julianDate,
  lstDegrees,
  raDecToAltAz,
} from '../utils/astronomy';
import { soundEngine } from '../utils/audio';

const SITE_PRESETS = [
  { label: 'Mauna Kea, HI', lat: 19.8207, lon: -155.4681 },
  { label: 'Atacama Paranal, CL', lat: -24.6272, lon: -70.4042 },
  { label: 'La Palma, ES', lat: 28.7636, lon: -17.8947 },
  { label: 'Flagstaff Dark Sky, AZ', lat: 35.1983, lon: -111.6513 },
  { label: 'Greenwich, UK', lat: 51.4769, lon: -0.0005 },
  { label: 'Sydney Observatory, AU', lat: -33.8599, lon: 151.2048 },
];

const LENS_PRESETS = [
  { label: 'Phone Wide (24mm)', w: 7.6, h: 5.7, focal: 24 },
  { label: 'Phone Tele (77mm)', w: 6.1, h: 4.5, focal: 77 },
  { label: '50mm APS-C', w: 23.5, h: 15.6, focal: 50 },
  { label: '135mm f/2', w: 23.5, h: 15.6, focal: 135 },
  { label: '250mm RedCat51', w: 23.5, h: 15.6, focal: 250 },
  { label: '400mm APO', w: 23.5, h: 15.6, focal: 400 },
  { label: '800mm Reflector', w: 23.5, h: 15.6, focal: 800 },
];

const STAR_MAP = Object.fromEntries(BRIGHT_STARS.map((s) => [s.id, s]));
const GALACTIC_POINTS = getGalacticPlanePoints(5);

export default function SkyMapView({
  isCrimson,
  onToggleCrimson,
  gpsCoords,
  backendUrl,
  mountStatus,
  activeTarget,
  onBack,
  onSelectTarget,
  onOpenCamera,
}) {
  const [site, setSite] = useState(() => {
    if (gpsCoords?.lat != null && gpsCoords?.lon != null) {
      return { lat: gpsCoords.lat, lon: gpsCoords.lon, source: 'GPS' };
    }
    return { lat: 34.0522, lon: -118.2437, source: 'Default (Set GPS/City)' };
  });

  const [baseNowMs, setBaseNowMs] = useState(() => Date.now());
  const [timeOffsetHrs, setTimeOffsetHrs] = useState(0);
  const [viewCenter, setViewCenter] = useState({ az: 180, alt: 42 });
  const [zoom, setZoom] = useState(1.25);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState('best'); // 'all' | 'above' | 'best' | 'phone' | 'nebula' | 'galaxy' | 'cluster' | 'planet'
  const [selectedId, setSelectedId] = useState(activeTarget?.id || 'M42');
  const [lensIdx, setLensIdx] = useState(2);
  const [gyroActive, setGyroActive] = useState(false);
  const [gyroNotice, setGyroNotice] = useState(null);
  const [slewFeedback, setSlewFeedback] = useState(null);

  const canvasRef = useRef(null);
  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, startAz: 180, startAlt: 42 });
  const screenTargetsRef = useRef([]);

  useEffect(() => {
    const id = setInterval(() => setBaseNowMs(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  const obsDate = useMemo(() => new Date(baseNowMs + timeOffsetHrs * 3600 * 1000), [baseNowMs, timeOffsetHrs]);
  const planets = useMemo(() => getPlanetPositions(obsDate), [obsDate]);
  const moon = useMemo(() => getMoonState(obsDate, site.lat, site.lon), [obsDate, site.lat, site.lon]);
  const sun = useMemo(() => {
    const eq = getSunEquatorial(obsDate);
    const hz = raDecToAltAz(eq.raHours, eq.decDeg, site.lat, site.lon, obsDate);
    return { ...eq, ...hz };
  }, [obsDate, site.lat, site.lon]);

  const lstStr = useMemo(() => {
    const jd = julianDate(obsDate);
    const hrs = lstDegrees(jd, site.lon) / 15.0;
    return formatRaHours(hrs);
  }, [obsDate, site.lon]);

  const allTargets = useMemo(() => {
    const combined = [...DEEP_SKY_CATALOG, ...planets, moon];
    return combined.map((obj) => {
      const hz = raDecToAltAz(obj.ra, obj.dec, site.lat, site.lon, obsDate);
      const moonSep = angularSeparationDeg(obj.ra, obj.dec, moon.ra, moon.dec);
      return {
        ...obj,
        altDeg: Number(hz.altDeg.toFixed(1)),
        azDeg: Number(hz.azDeg.toFixed(1)),
        moonSepDeg: Number(moonSep.toFixed(1)),
      };
    });
  }, [planets, moon, site.lat, site.lon, obsDate]);

  const filteredTargets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allTargets
      .filter((t) => {
        if (q) {
          const hay = `${t.id} ${t.name} ${t.type} ${t.constellation || ''}`.toLowerCase();
          return hay.includes(q);
        }
        if (filterMode === 'above') return t.altDeg > 5;
        if (filterMode === 'best') return t.altDeg >= 25;
        if (filterMode === 'phone') return t.altDeg > 15 && (t.mag <= 5.8 || (t.sizeArcmin || 0) >= 35 || t.type === 'Moon' || t.type === 'Planet');
        if (filterMode === 'nebula') return t.type.toLowerCase().includes('nebula') || t.type.toLowerCase().includes('remnant');
        if (filterMode === 'galaxy') return t.type.toLowerCase().includes('galaxy');
        if (filterMode === 'cluster') return t.type.toLowerCase().includes('cluster');
        if (filterMode === 'planet') return t.type === 'Planet' || t.type === 'Moon';
        return true;
      })
      .sort((a, b) => b.altDeg - a.altDeg);
  }, [allTargets, searchQuery, filterMode]);

  const selectedTarget = useMemo(() => {
    return allTargets.find((t) => t.id === selectedId) || allTargets[0];
  }, [allTargets, selectedId]);

  const altProfile = useMemo(() => {
    if (!selectedTarget) return null;
    return computeAltitudeProfile(selectedTarget.ra, selectedTarget.dec, site.lat, site.lon, obsDate);
  }, [selectedTarget, site.lat, site.lon, obsDate]);

  const activeLens = LENS_PRESETS[lensIdx] || LENS_PRESETS[2];
  const fov = useMemo(
    () => computeSensorFovDeg(activeLens.w, activeLens.h, activeLens.focal),
    [activeLens]
  );

  // Gyroscope Compass Mode ('Point at Sky')
  useEffect(() => {
    if (!gyroActive) return undefined;
    const onOrientation = (ev) => {
      let compassAz = null;
      if (typeof ev.webkitCompassHeading === 'number') {
        compassAz = ev.webkitCompassHeading;
      } else if (typeof ev.alpha === 'number') {
        compassAz = (360 - ev.alpha) % 360;
      }
      const betaAlt = typeof ev.beta === 'number' ? Math.max(-5, Math.min(89, ev.beta - 15)) : 40;
      if (compassAz !== null && Number.isFinite(compassAz)) {
        setViewCenter({ az: (compassAz + 360) % 360, alt: betaAlt });
      }
    };
    window.addEventListener('deviceorientation', onOrientation);
    return () => window.removeEventListener('deviceorientation', onOrientation);
  }, [gyroActive]);

  const toggleGyro = async () => {
    soundEngine.playClick();
    if (gyroActive) {
      setGyroActive(false);
      setGyroNotice(null);
      return;
    }
    try {
      if (
        typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission === 'function'
      ) {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm !== 'granted') {
          setGyroNotice('Compass permission denied on this device.');
          return;
        }
      }
      if (!('ondeviceorientation' in window)) {
        setGyroNotice('Gyroscope compass sensor not reported by this browser; drag map manually.');
        return;
      }
      setGyroActive(true);
      setGyroNotice('Pointing synced to device compass');
    } catch {
      setGyroNotice('Gyroscope requires HTTPS mobile device.');
    }
  };

  const handleRequestGps = () => {
    soundEngine.playClick();
    if (!('geolocation' in navigator)) {
      setGyroNotice('Browser geolocation unavailable; enter Latitude/Longitude manually.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setSite({
          lat: Number(pos.coords.latitude.toFixed(4)),
          lon: Number(pos.coords.longitude.toFixed(4)),
          source: 'GPS Locked',
        });
        setGyroNotice(null);
      },
      () => {
        setGyroNotice('GPS permission declined — pick an observatory preset or enter Lat/Lon.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  // Interactive Sky Canvas Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const project = (altDeg, azDeg, w, h) => {
      const DEG = Math.PI / 180;
      const alt0 = viewCenter.alt * DEG;
      const az0 = viewCenter.az * DEG;
      const alt = altDeg * DEG;
      const az = azDeg * DEG;
      const dAz = az - az0;

      const cosC = Math.sin(alt0) * Math.sin(alt) + Math.cos(alt0) * Math.cos(alt) * Math.cos(dAz);
      if (cosC < -0.22) return null; // Behind camera hemisphere

      const k = 2.0 / Math.max(0.15, 1.0 + cosC);
      const scale = Math.min(w, h) * 0.42 * zoom;
      const x = w / 2 + scale * k * Math.cos(alt) * Math.sin(dAz);
      const y = h / 2 - scale * k * (Math.cos(alt0) * Math.sin(alt) - Math.sin(alt0) * Math.cos(alt) * Math.cos(dAz));
      return { x, y, cosC };
    };

    const draw = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.max(1, Math.floor(w * dpr));
        canvas.height = Math.max(1, Math.floor(h * dpr));
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep OLED Sky Canvas
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);

      // Faint twilight / sky dome glow near zenith/horizon
      const skyGrad = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, Math.max(w, h) * 0.65);
      skyGrad.addColorStop(0, isCrimson ? 'rgba(40, 4, 4, 0.25)' : 'rgba(12, 22, 34, 0.42)');
      skyGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, w, h);

      // Altitude-Azimuth Coordinate Grid
      ctx.lineWidth = 0.7;
      ctx.strokeStyle = isCrimson ? 'rgba(220, 38, 38, 0.14)' : 'rgba(255, 255, 255, 0.07)';
      [0, 30, 60].forEach((altRing) => {
        ctx.beginPath();
        let started = false;
        for (let az = 0; az <= 360; az += 4) {
          const p = project(altRing, az, w, h);
          if (p) {
            if (!started) {
              ctx.moveTo(p.x, p.y);
              started = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
          } else {
            started = false;
          }
        }
        ctx.strokeStyle =
          altRing === 0
            ? isCrimson
              ? 'rgba(239, 68, 68, 0.55)'
              : 'rgba(56, 178, 172, 0.45)'
            : isCrimson
              ? 'rgba(220, 38, 38, 0.12)'
              : 'rgba(255, 255, 255, 0.06)';
        ctx.lineWidth = altRing === 0 ? 1.4 : 0.7;
        ctx.stroke();
      });

      // Galactic Plane (Milky Way) Band
      ctx.save();
      ctx.strokeStyle = isCrimson ? 'rgba(220, 38, 38, 0.10)' : 'rgba(56, 178, 172, 0.09)';
      ctx.lineWidth = 22 * zoom;
      ctx.lineCap = 'round';
      ctx.beginPath();
      let mwStarted = false;
      for (const gp of GALACTIC_POINTS) {
        const hz = raDecToAltAz(gp.ra, gp.dec, site.lat, site.lon, obsDate);
        const p = project(hz.altDeg, hz.azDeg, w, h);
        if (p && hz.altDeg > -10) {
          if (!mwStarted) {
            ctx.moveTo(p.x, p.y);
            mwStarted = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          mwStarted = false;
        }
      }
      ctx.stroke();
      ctx.restore();

      // Cardinal Direction Labels
      ctx.font = '600 11px "JetBrains Mono", monospace';
      [
        { label: 'N', az: 0 },
        { label: 'E', az: 90 },
        { label: 'S', az: 180 },
        { label: 'W', az: 270 },
      ].forEach((c) => {
        const p = project(2, c.az, w, h);
        if (p) {
          ctx.fillStyle = isCrimson ? '#ef4444' : '#38B2AC';
          ctx.fillText(c.label, p.x - 4, p.y);
        }
      });

      // Constellation Lines
      ctx.strokeStyle = isCrimson ? 'rgba(239, 68, 68, 0.25)' : 'rgba(140, 144, 153, 0.28)';
      ctx.lineWidth = 1.0;
      for (const con of CONSTELLATIONS) {
        for (const [idA, idB] of con.lines) {
          const sA = STAR_MAP[idA];
          const sB = STAR_MAP[idB];
          if (!sA || !sB) continue;
          const hzA = raDecToAltAz(sA.ra, sA.dec, site.lat, site.lon, obsDate);
          const hzB = raDecToAltAz(sB.ra, sB.dec, site.lat, site.lon, obsDate);
          if (hzA.altDeg < -8 && hzB.altDeg < -8) continue;
          const pA = project(hzA.altDeg, hzA.azDeg, w, h);
          const pB = project(hzB.altDeg, hzB.azDeg, w, h);
          if (pA && pB && Math.hypot(pA.x - pB.x, pA.y - pB.y) < w * 0.85) {
            ctx.beginPath();
            ctx.moveTo(pA.x, pA.y);
            ctx.lineTo(pB.x, pB.y);
            ctx.stroke();
          }
        }
        const hzC = raDecToAltAz(con.centerRa, con.centerDec, site.lat, site.lon, obsDate);
        const pC = project(hzC.altDeg, hzC.azDeg, w, h);
        if (pC && hzC.altDeg > 3) {
          ctx.fillStyle = isCrimson ? 'rgba(239, 68, 68, 0.35)' : 'rgba(244, 243, 239, 0.26)';
          ctx.font = '9px "JetBrains Mono", monospace';
          ctx.fillText(con.name.toUpperCase(), pC.x, pC.y);
        }
      }

      // Bright Stars
      for (const st of BRIGHT_STARS) {
        const hz = raDecToAltAz(st.ra, st.dec, site.lat, site.lon, obsDate);
        if (hz.altDeg < -2) continue;
        const p = project(hz.altDeg, hz.azDeg, w, h);
        if (!p || p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) continue;

        const rad = Math.max(1.2, (3.6 - st.mag * 0.72) * Math.min(1.5, Math.sqrt(zoom)));
        ctx.fillStyle = isCrimson ? '#fca5a5' : bvToHexColor(st.bv);
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();

        if (st.mag < 1.35 || zoom > 2.2) {
          ctx.fillStyle = isCrimson ? 'rgba(252, 165, 165, 0.68)' : 'rgba(244, 243, 239, 0.58)';
          ctx.font = '10px "Inter", sans-serif';
          ctx.fillText(st.name, p.x + rad + 4, p.y + 3);
        }
      }

      // Messier + NGC + Planets + Moon Interactive Nodes
      const hitList = [];
      for (const t of allTargets) {
        if (t.altDeg < -4) continue;
        const p = project(t.altDeg, t.azDeg, w, h);
        if (!p || p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) continue;

        const isSel = t.id === selectedId;
        hitList.push({ id: t.id, x: p.x, y: p.y, r: isSel ? 18 : 12 });

        if (t.id === 'Moon') {
          ctx.fillStyle = isCrimson ? '#ef4444' : '#F4F3EF';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(`MOON ${moon.illuminationPct}%`, p.x + 11, p.y + 4);
        } else if (t.type === 'Planet') {
          ctx.fillStyle = isCrimson ? '#f87171' : t.color || '#E5A93C';
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.fillText(t.name.toUpperCase(), p.x + 8, p.y + 3);
        } else {
          // Deep Sky Object marker (ellipse/diamond/circle)
          const strokeCol = isSel
            ? isCrimson
              ? '#ef4444'
              : '#E5A93C'
            : isCrimson
              ? 'rgba(239, 68, 68, 0.55)'
              : 'rgba(56, 178, 172, 0.72)';

          ctx.strokeStyle = strokeCol;
          ctx.lineWidth = isSel ? 2.0 : 1.1;
          ctx.beginPath();
          ctx.ellipse(p.x, p.y, isSel ? 9 : 5, isSel ? 6.5 : 3.8, -0.3, 0, Math.PI * 2);
          ctx.stroke();

          if (isSel || t.mag <= 6.2 || zoom >= 1.8) {
            ctx.fillStyle = isSel
              ? isCrimson
                ? '#fca5a5'
                : '#E5A93C'
              : isCrimson
                ? 'rgba(239, 68, 68, 0.72)'
                : 'rgba(244, 243, 239, 0.72)';
            ctx.font = `${isSel ? '600 ' : ''}10px "JetBrains Mono", monospace`;
            ctx.fillText(t.id, p.x + 9, p.y + 3);
          }
        }

        // Camera FOV Framing Rectangle centered on Selected Target
        if (isSel) {
          const pxPerDeg = ((Math.min(w, h) * 0.42 * zoom * 2.0) / (1.0 + Math.max(0.15, p.cosC))) * (Math.PI / 180);
          const fovWpx = Math.max(14, fov.widthDeg * pxPerDeg);
          const fovHpx = Math.max(10, fov.heightDeg * pxPerDeg);
          ctx.save();
          ctx.strokeStyle = isCrimson ? '#ef4444' : '#E5A93C';
          ctx.setLineDash([5, 3]);
          ctx.lineWidth = 1.4;
          ctx.strokeRect(p.x - fovWpx / 2, p.y - fovHpx / 2, fovWpx, fovHpx);
          ctx.setLineDash([]);
          ctx.fillStyle = isCrimson ? '#fca5a5' : '#E5A93C';
          ctx.font = '9px "JetBrains Mono", monospace';
          ctx.fillText(
            `${activeLens.focal}mm FOV (${fov.widthDeg}°×${fov.heightDeg}°)`,
            p.x - fovWpx / 2,
            p.y - fovHpx / 2 - 6
          );
          ctx.restore();
        }
      }
      screenTargetsRef.current = hitList;
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [isCrimson, allTargets, selectedId, viewCenter, zoom, site.lat, site.lon, obsDate, moon, fov, activeLens]);

  const handleCanvasPointerDown = (e) => {
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      startAz: viewCenter.az,
      startAlt: viewCenter.alt,
    };
  };

  const handleCanvasPointerMove = (e) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
    const sens = 0.28 / Math.max(0.5, zoom);
    setViewCenter({
      az: (dragRef.current.startAz - dx * sens + 360) % 360,
      alt: Math.max(-10, Math.min(89, dragRef.current.startAlt + dy * sens)),
    });
  };

  const handleCanvasPointerUp = (e) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (wasMoved || !canvasRef.current) return;

    const rect = canvasRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    let best = null;
    let bestD = 26;
    for (const item of screenTargetsRef.current) {
      const d = Math.hypot(item.x - x, item.y - y);
      if (d < bestD) {
        bestD = d;
        best = item;
      }
    }
    if (best) {
      soundEngine.playClick();
      setSelectedId(best.id);
    }
  };

  const centerOnTarget = (target) => {
    soundEngine.playClick();
    setSelectedId(target.id);
    setViewCenter({ az: target.azDeg, alt: Math.max(5, Math.min(88, target.altDeg)) });
  };

  const handleSlewMount = async () => {
    if (!selectedTarget) return;
    soundEngine.playClick();
    try {
      const res = await fetch(`${backendUrl || ''}/api/hardware/mount/slew`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raHours: selectedTarget.ra, decDeg: selectedTarget.dec }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setSlewFeedback(errData.detail || 'Mount slew unavailable');
      } else {
        setSlewFeedback(`Slewing mount to ${selectedTarget.id}...`);
      }
    } catch {
      setSlewFeedback('Connect an ASCOM Alpaca mount in Connections -> Mount & Scope.');
    }
    setTimeout(() => setSlewFeedback(null), 4000);
  };

  return (
    <div
      className={`fixed inset-0 z-30 flex flex-col lg:flex-row overflow-hidden ${
        isCrimson ? 'theme-crimson bg-black text-red-400' : 'bg-black text-ink'
      }`}
    >
      {/* Left Interactive Sky Dome Canvas */}
      <div className="relative flex-1 h-full overflow-hidden">
        <canvas
          ref={canvasRef}
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onWheel={(e) => {
            e.preventDefault();
            setZoom((z) => Math.max(0.75, Math.min(4.8, z * (e.deltaY < 0 ? 1.12 : 0.89))));
          }}
          className="w-full h-full block cursor-grab active:cursor-grabbing"
        />

        {/* Top Bar */}
        <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
          <div className="flex items-center gap-2 pointer-events-auto">
            <button
              id="skymap-back-btn"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onBack();
              }}
              className="h-9 px-3.5 rounded-full instrument-panel flex items-center gap-1.5 text-xs font-medium hover:border-line/25"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back</span>
            </button>

            <div className="h-9 px-3 rounded-full instrument-panel hidden sm:flex items-center gap-2.5 font-instrument text-[10px]">
              <span className="text-secondary">LST {lstStr}</span>
              <span className="opacity-45">|</span>
              <span className="opacity-75">
                {sun.altDeg < -18 ? 'ASTRONOMICAL DARK' : sun.altDeg < 0 ? 'TWILIGHT' : 'DAYLIGHT'}
              </span>
              <span className="opacity-45">|</span>
              <span className="flex items-center gap-1 text-accent">
                <Moon className="w-3 h-3" /> {moon.illuminationPct}%
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 pointer-events-auto">
            <button
              id="skymap-gps-btn"
              type="button"
              onClick={handleRequestGps}
              className="h-9 px-3 rounded-full instrument-panel flex items-center gap-1.5 text-[11px] hover:border-line/25"
              title="Use Browser GPS Location"
            >
              <MapPin className="w-3.5 h-3.5 text-accent" />
              <span className="hidden sm:inline">{site.lat.toFixed(2)}°, {site.lon.toFixed(2)}°</span>
              <span className="opacity-60 text-[10px]">({site.source})</span>
            </button>

            <button
              id="skymap-gyro-btn"
              type="button"
              onClick={toggleGyro}
              className={`h-9 px-3 rounded-full border flex items-center gap-1.5 text-[11px] transition-all ${
                gyroActive
                  ? 'bg-secondary text-black border-secondary font-semibold'
                  : 'instrument-panel hover:border-line/25'
              }`}
              title="Sync sky dome to phone gyroscope"
            >
              <Compass className="w-3.5 h-3.5" />
              <span className="hidden md:inline">{gyroActive ? 'Compass Live' : 'Point at Sky'}</span>
            </button>

            {onToggleCrimson && (
              <button
                id="skymap-toggle-crimson"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  onToggleCrimson();
                }}
                className={`h-9 w-9 rounded-full border flex items-center justify-center transition-all active:scale-95 ${
                  isCrimson
                    ? 'bg-red-600 text-black border-red-500'
                    : 'instrument-panel hover:border-line/25 text-ink-secondary hover:text-ink'
                }`}
                aria-label="Toggle 656nm Crimson Night Vision"
                title="Toggle 656nm Crimson Night Vision"
              >
                {isCrimson ? <Flame className="w-3.5 h-3.5 fill-current" /> : <Moon className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>
        </div>

        {gyroNotice && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full instrument-panel text-[11px] text-accent font-instrument">
            {gyroNotice}
          </div>
        )}

        {/* Bottom Time & Zoom Strip */}
        <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
          <div className="px-3.5 py-2 rounded-2xl instrument-panel flex flex-wrap items-center gap-3 pointer-events-auto text-xs">
            <div className="flex items-center gap-1.5 font-instrument text-[11px]">
              <Clock className="w-3.5 h-3.5 text-accent" />
              <span>{obsDate.toTimeString().slice(0, 5)}</span>
              {timeOffsetHrs !== 0 && (
                <span className="text-secondary">({timeOffsetHrs > 0 ? `+${timeOffsetHrs}h` : `${timeOffsetHrs}h`})</span>
              )}
            </div>
            <input
              id="skymap-time-slider"
              type="range"
              min="-12"
              max="12"
              step="0.5"
              value={timeOffsetHrs}
              onChange={(e) => setTimeOffsetHrs(Number(e.target.value))}
              className="precision-slider w-28 sm:w-40"
            />
            <button
              type="button"
              onClick={() => setTimeOffsetHrs(0)}
              className="px-2 py-0.5 rounded bg-surface/10 font-instrument text-[10px] hover:bg-surface/20"
            >
              NOW
            </button>
          </div>

          <div className="flex items-center gap-1.5 pointer-events-auto">
            <button
              type="button"
              onClick={() => setViewCenter({ az: 180, alt: 45 })}
              className="h-9 px-3 rounded-full instrument-panel text-[11px] font-instrument"
            >
              LOOK S
            </button>
            <button
              type="button"
              onClick={() => setViewCenter({ az: 0, alt: 45 })}
              className="h-9 px-3 rounded-full instrument-panel text-[11px] font-instrument"
            >
              LOOK N
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.75, z * 0.82))}
              className="h-9 w-9 rounded-full instrument-panel font-instrument"
            >
              -
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(4.8, z * 1.22))}
              className="h-9 w-9 rounded-full instrument-panel font-instrument"
            >
              +
            </button>
          </div>
        </div>
      </div>

      {/* Right Target Planner & Ephemeris Panel */}
      <aside className="w-full lg:w-[390px] max-h-[48vh] lg:max-h-full border-t lg:border-t-0 lg:border-l border-line/[0.08] bg-black/95 flex flex-col overflow-hidden">
        {/* Search & Filter Header */}
        <div className="p-4 border-b border-line/[0.08] space-y-2.5 flex-shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-3 opacity-50" />
            <input
              id="skymap-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search 130+ objects (M42, Andromeda, Veil, Jupiter)..."
              className="w-full h-9 pl-9 pr-3 rounded-xl text-xs bg-surface/[0.04] border border-line/15 outline-none focus:border-accent"
            />
          </div>

          <div className="flex flex-wrap gap-1">
            {[
              { id: 'best', label: 'Best Tonight' },
              { id: 'phone', label: 'Phone-Ready' },
              { id: 'above', label: 'Above Horizon' },
              { id: 'nebula', label: 'Nebulae' },
              { id: 'galaxy', label: 'Galaxies' },
              { id: 'planet', label: 'Moon/Planets' },
              { id: 'all', label: 'All 135' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterMode(f.id)}
                className={`px-2 py-1 rounded-md font-instrument text-[10px] border transition-all ${
                  filterMode === f.id
                    ? 'bg-accent text-black border-accent font-semibold'
                    : 'border-line/10 bg-surface/[0.02] opacity-70 hover:opacity-100'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Manual Observatory Location Preset & Optics FOV */}
          <div className="grid grid-cols-2 gap-1.5">
            <select
              aria-label="Observatory Location Preset"
              onChange={(e) => {
                const chosen = SITE_PRESETS[Number(e.target.value)];
                if (chosen) setSite({ lat: chosen.lat, lon: chosen.lon, source: chosen.label });
              }}
              className="h-8 px-2 rounded-lg bg-surface/[0.04] border border-line/10 text-[11px] outline-none"
              defaultValue=""
            >
              <option value="" disabled>Observatory Presets...</option>
              {SITE_PRESETS.map((p, idx) => (
                <option key={p.label} value={idx} className="bg-black text-ink-strong">
                  {p.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Lens and Sensor FOV"
              value={lensIdx}
              onChange={(e) => setLensIdx(Number(e.target.value))}
              className="h-8 px-2 rounded-lg bg-surface/[0.04] border border-line/10 text-[11px] outline-none"
            >
              {LENS_PRESETS.map((l, idx) => (
                <option key={l.label} value={idx} className="bg-black text-ink-strong">
                  {l.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Selected Target Details & 24h Altitude Curve */}
        {selectedTarget && (
          <div className="p-4 border-b border-line/[0.08] space-y-3 flex-shrink-0 bg-surface/[0.015]">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-instrument text-xs px-2 py-0.5 rounded bg-accent/20 text-accent font-semibold">
                    {selectedTarget.id}
                  </span>
                  <span className="text-[11px] opacity-65">{selectedTarget.type}</span>
                </div>
                <h3 className="text-sm font-semibold mt-1">{selectedTarget.name}</h3>
              </div>
              <div className="text-right font-instrument text-[11px]">
                <div className={selectedTarget.altDeg >= 25 ? 'text-secondary font-semibold' : 'opacity-70'}>
                  ALT {selectedTarget.altDeg}° · AZ {selectedTarget.azDeg}°
                </div>
                <div className="opacity-55 text-[10px]">
                  Mag {selectedTarget.mag} · {selectedTarget.sizeArcmin}&apos;
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 font-instrument text-[10px] opacity-75">
              <div>RA {formatRaHours(selectedTarget.ra)}</div>
              <div className="text-right">DEC {formatDecDeg(selectedTarget.dec)}</div>
              <div>MOON SEP: {selectedTarget.moonSepDeg}°</div>
              <div className="text-right">
                {altProfile ? `PEAK ${altProfile.transitAlt}° AT ${altProfile.transitTimeLabel}` : ''}
              </div>
            </div>

            {/* 24h Altitude vs Dark Sky Chart */}
            {altProfile && (
              <div className="rounded-xl bg-black border border-line/[0.07] p-2">
                <svg viewBox="0 0 240 56" className="w-full h-14 block">
                  {/* Horizon & 30 deg guideline */}
                  <line x1="0" y1="42" x2="240" y2="42" stroke="var(--svg-grid-strong)" strokeWidth="1" />
                  <line x1="0" y1="26" x2="240" y2="26" stroke="var(--svg-alt-ref)" strokeDasharray="3 3" />
                  {altProfile.samples.map((s, idx) =>
                    s.isAstroDark ? (
                      <rect
                        key={idx}
                        x={(idx / 24) * 240}
                        y="0"
                        width={240 / 24}
                        height="42"
                        fill="var(--svg-alt-fill)"
                      />
                    ) : null
                  )}
                  <path
                    d={altProfile.samples
                      .map((s, idx) => {
                        const x = (idx / 24) * 240;
                        const y = Math.max(2, Math.min(54, 42 - (s.altDeg / 90) * 40));
                        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
                      })
                      .join(' ')}
                    fill="none"
                    stroke="var(--svg-curve-rgb)"
                    strokeWidth="1.8"
                  />
                  {/* Current time cursor */}
                  <line x1="120" y1="0" x2="120" y2="56" stroke="var(--svg-alt-now)" strokeDasharray="2 2" />
                </svg>
                <div className="flex justify-between font-instrument text-[9px] opacity-55 mt-1">
                  <span>-12H</span>
                  <span className="flex items-center gap-1">
                    <Sun className="w-2.5 h-2.5" /> DARK BAND: {altProfile.hoursAbove30Dark}h ABOVE 30°
                  </span>
                  <span>+12H</span>
                </div>
              </div>
            )}

            <p className="text-[11px] opacity-75 leading-relaxed">{selectedTarget.note}</p>

            {slewFeedback && (
              <div className="px-3 py-1.5 rounded-lg bg-accent/15 border border-accent/35 text-[11px] font-instrument text-accent">
                {slewFeedback}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                id="skymap-set-target-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  onSelectTarget({
                    id: selectedTarget.id,
                    name: `${selectedTarget.id} ${selectedTarget.name}`,
                    raHours: selectedTarget.ra,
                    decDeg: selectedTarget.dec,
                    focalLengthMm: activeLens.focal,
                    siteLat: site.lat,
                    siteLon: site.lon,
                  });
                }}
                className="flex-1 h-9 px-3 rounded-full bg-accent text-black font-semibold text-[11px] uppercase tracking-wider flex items-center justify-center gap-1.5 hover:bg-accent-hover"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>Track in Studio</span>
              </button>

              <button
                id="skymap-shoot-phone-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  if (onSelectTarget) {
                    onSelectTarget(
                      {
                        id: selectedTarget.id,
                        name: `${selectedTarget.id} ${selectedTarget.name}`,
                        raHours: selectedTarget.ra,
                        decDeg: selectedTarget.dec,
                        focalLengthMm: activeLens.focal,
                        siteLat: site.lat,
                        siteLon: site.lon,
                      },
                      false
                    );
                  }
                  onOpenCamera();
                }}
                className="h-9 px-3 rounded-full border border-line/15 bg-surface/[0.04] hover:bg-surface/[0.1] text-[11px] font-medium flex items-center gap-1.5"
                title="Open Phone Camera on this Target"
              >
                <Camera className="w-3.5 h-3.5 text-secondary" />
                <span>Shoot</span>
              </button>

              {mountStatus?.connected && (
                <button
                  id="skymap-slew-btn"
                  type="button"
                  onClick={handleSlewMount}
                  className="h-9 px-3 rounded-full border border-secondary/45 bg-secondary/15 text-secondary text-[11px] font-semibold flex items-center gap-1"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  <span>GoTo</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Filtered Catalog List */}
        <div className="flex-1 overflow-y-auto divide-y divide-line/[0.06]">
          {filteredTargets.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => centerOnTarget(item)}
              className={`w-full px-4 py-2.5 flex items-center justify-between text-left transition-colors ${
                selectedId === item.id ? 'bg-accent/12' : 'hover:bg-surface/[0.04]'
              }`}
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-instrument text-xs font-semibold text-accent">{item.id}</span>
                  <span className="text-xs font-medium">{item.name}</span>
                </div>
                <div className="text-[10px] opacity-55">
                  {item.type} · Mag {item.mag}
                </div>
              </div>
              <div className="text-right font-instrument text-[10px]">
                <div className={item.altDeg > 20 ? 'text-secondary' : 'opacity-50'}>
                  <Sparkles className="w-2.5 h-2.5 inline mr-1" />
                  {item.altDeg}° ALT
                </div>
                <div className="opacity-45">
                  <Telescope className="w-2.5 h-2.5 inline mr-1" />
                  {item.azDeg}° AZ
                </div>
              </div>
            </button>
          ))}
        </div>
      </aside>
    </div>
  );
}
