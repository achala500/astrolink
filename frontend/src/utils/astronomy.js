/**
 * Real-World Astronomical Ephemeris & Coordinate Geometry Engine.
 *
 * Implements Julian Date, Greenwich/Local Sidereal Time, Equatorial <-> Horizontal
 * transforms, Solar position & Astronomical Twilight bounds, Lunar phase & position,
 * Keplerian bright planet positions, and Camera Sensor Field-of-View calculations.
 */

const DEG2RAD = Math.PI / 180.0;
const RAD2DEG = 180.0 / Math.PI;

export function normalizeDeg(deg) {
  let d = deg % 360.0;
  if (d < 0) d += 360.0;
  return d;
}

export function normalizeHours(h) {
  let x = h % 24.0;
  if (x < 0) x += 24.0;
  return x;
}

export function julianDate(date = new Date()) {
  return date.getTime() / 86400000.0 + 2440587.5;
}

export function gmstDegrees(jd) {
  const T = (jd - 2451545.0) / 36525.0;
  const theta =
    280.46061837 +
    360.98564736629 * (jd - 2451545.0) +
    0.000387933 * T * T -
    (T * T * T) / 38710000.0;
  return normalizeDeg(theta);
}

export function lstDegrees(jd, lonDeg) {
  return normalizeDeg(gmstDegrees(jd) + lonDeg);
}

export function formatRaHours(raHours) {
  const norm = normalizeHours(raHours);
  const h = Math.floor(norm);
  const mFloat = (norm - h) * 60.0;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60.0);
  if (s === 60) return `${String(h).padStart(2, '0')}h ${String(m + 1).padStart(2, '0')}m`;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

export function formatDecDeg(decDeg) {
  const sign = decDeg >= 0 ? '+' : '-';
  const abs = Math.abs(decDeg);
  const d = Math.floor(abs);
  const m = Math.round((abs - d) * 60.0);
  return `${sign}${d}° ${String(m).padStart(2, '0')}'`;
}

export function raDecToAltAz(raHours, decDeg, latDeg, lonDeg, date = new Date()) {
  const jd = julianDate(date);
  const lst = lstDegrees(jd, lonDeg);
  const haDeg = lst - raHours * 15.0;

  const haRad = haDeg * DEG2RAD;
  const decRad = decDeg * DEG2RAD;
  const latRad = latDeg * DEG2RAD;

  const sinAlt = Math.sin(decRad) * Math.sin(latRad) + Math.cos(decRad) * Math.cos(latRad) * Math.cos(haRad);
  const altRad = Math.asin(Math.max(-1.0, Math.min(1.0, sinAlt)));

  const cosAlt = Math.max(1e-7, Math.cos(altRad));
  const cosAz = (Math.sin(decRad) - Math.sin(altRad) * Math.sin(latRad)) / (cosAlt * Math.max(1e-7, Math.cos(latRad)));
  let azDeg = Math.acos(Math.max(-1.0, Math.min(1.0, cosAz))) * RAD2DEG;
  if (Math.sin(haRad) > 0) {
    azDeg = 360.0 - azDeg;
  }

  return {
    altDeg: altRad * RAD2DEG,
    azDeg: normalizeDeg(azDeg),
    haHours: normalizeHours(haDeg / 15.0),
  };
}

export function altAzToRaDec(altDeg, azDeg, latDeg, lonDeg, date = new Date()) {
  const jd = julianDate(date);
  const lst = lstDegrees(jd, lonDeg);

  const altRad = altDeg * DEG2RAD;
  const azRad = azDeg * DEG2RAD;
  const latRad = latDeg * DEG2RAD;

  const sinDec = Math.sin(altRad) * Math.sin(latRad) + Math.cos(altRad) * Math.cos(latRad) * Math.cos(azRad);
  const decRad = Math.asin(Math.max(-1.0, Math.min(1.0, sinDec)));

  const y = -Math.cos(altRad) * Math.sin(azRad);
  const x = Math.sin(altRad) * Math.cos(latRad) - Math.cos(altRad) * Math.sin(latRad) * Math.cos(azRad);
  const haDeg = Math.atan2(y, x) * RAD2DEG;
  const raDeg = normalizeDeg(lst - haDeg);

  return {
    raHours: raDeg / 15.0,
    decDeg: decRad * RAD2DEG,
  };
}

export function angularSeparationDeg(ra1Hours, dec1Deg, ra2Hours, dec2Deg) {
  const a1 = ra1Hours * 15.0 * DEG2RAD;
  const d1 = dec1Deg * DEG2RAD;
  const a2 = ra2Hours * 15.0 * DEG2RAD;
  const d2 = dec2Deg * DEG2RAD;
  const cosSep = Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2);
  return Math.acos(Math.max(-1.0, Math.min(1.0, cosSep))) * RAD2DEG;
}

export function bvToHexColor(bv = 0.2) {
  if (bv < -0.1) return '#9CBFFF';
  if (bv < 0.2) return '#DAE8FF';
  if (bv < 0.55) return '#F4F3EF';
  if (bv < 1.0) return '#F8DC9C';
  return '#E5A93C';
}

export function getSunEquatorial(date = new Date()) {
  const jd = julianDate(date);
  const d = jd - 2451545.0;
  const g = normalizeDeg(357.529 + 0.98560028 * d) * DEG2RAD;
  const q = normalizeDeg(280.459 + 0.98564736 * d);
  const L = normalizeDeg(q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG2RAD;
  const e = (23.439 - 0.00000036 * d) * DEG2RAD;
  const raRad = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const decRad = Math.asin(Math.sin(e) * Math.sin(L));
  return {
    raHours: normalizeHours((raRad * RAD2DEG) / 15.0),
    decDeg: decRad * RAD2DEG,
    eclipticLonDeg: normalizeDeg(L * RAD2DEG),
  };
}

export function getMoonState(date = new Date(), latDeg = 34.0, lonDeg = -118.0) {
  const jd = julianDate(date);
  const d = jd - 2451545.0;

  // Low-precision analytical lunar ephemeris (accurate to ~0.2 deg)
  const L = normalizeDeg(218.316 + 13.176396 * d);
  const M = normalizeDeg(134.963 + 13.064993 * d) * DEG2RAD;
  const F = normalizeDeg(93.272 + 13.229350 * d) * DEG2RAD;

  const lonDegEcl = L + 6.289 * Math.sin(M);
  const latDegEcl = 5.128 * Math.sin(F);

  const eps = (23.439 - 0.00000036 * d) * DEG2RAD;
  const lam = lonDegEcl * DEG2RAD;
  const bet = latDegEcl * DEG2RAD;

  const x = Math.cos(bet) * Math.cos(lam);
  const y = Math.cos(eps) * Math.cos(bet) * Math.sin(lam) - Math.sin(eps) * Math.sin(bet);
  const z = Math.sin(eps) * Math.cos(bet) * Math.sin(lam) + Math.cos(eps) * Math.sin(bet);

  const raHours = normalizeHours((Math.atan2(y, x) * RAD2DEG) / 15.0);
  const decDeg = Math.asin(Math.max(-1.0, Math.min(1.0, z))) * RAD2DEG;

  const sun = getSunEquatorial(date);
  const elong = normalizeDeg(lonDegEcl - sun.eclipticLonDeg);
  const illum = 0.5 * (1.0 - Math.cos(elong * DEG2RAD));

  let phaseName = 'New Moon';
  if (elong >= 15 && elong < 75) phaseName = 'Waxing Crescent';
  else if (elong >= 75 && elong < 105) phaseName = 'First Quarter';
  else if (elong >= 105 && elong < 165) phaseName = 'Waxing Gibbous';
  else if (elong >= 165 && elong < 195) phaseName = 'Full Moon';
  else if (elong >= 195 && elong < 255) phaseName = 'Waning Gibbous';
  else if (elong >= 255 && elong < 285) phaseName = 'Last Quarter';
  else if (elong >= 285 && elong < 345) phaseName = 'Waning Crescent';

  const hz = raDecToAltAz(raHours, decDeg, latDeg, lonDeg, date);

  return {
    id: 'Moon',
    name: `Moon (${phaseName})`,
    type: 'Moon',
    ra: raHours,
    dec: decDeg,
    altDeg: hz.altDeg,
    azDeg: hz.azDeg,
    illuminationPct: Math.round(illum * 100),
    phaseName,
    elongationDeg: elong,
    mag: -12.0 + 3.5 * (1.0 - illum),
    sizeArcmin: 31,
  };
}

// Orbital elements at J2000 (a, e, I, L0, wbar, node, meanMotion)
const PLANET_ELEMENTS = [
  { id: 'Venus', name: 'Venus', a: 0.72333, e: 0.00677, I: 3.3947, L0: 181.9797, wb: 131.533, node: 76.680, n: 1.602130, mag: -4.0, color: '#F4F3EF' },
  { id: 'Mars', name: 'Mars', a: 1.52366, e: 0.09341, I: 1.8506, L0: 355.4533, wb: 336.041, node: 49.579, n: 0.524021, mag: 0.2, color: '#D93829' },
  { id: 'Jupiter', name: 'Jupiter', a: 5.20336, e: 0.04839, I: 1.3053, L0: 34.4044, wb: 14.754, node: 100.556, n: 0.083091, mag: -2.3, color: '#E5A93C' },
  { id: 'Saturn', name: 'Saturn', a: 9.53707, e: 0.05415, I: 2.4845, L0: 49.9443, wb: 92.432, node: 113.715, n: 0.033460, mag: 0.6, color: '#F2D08A' },
];

function _heliocentricXYZ(el, dDays) {
  const M = normalizeDeg(el.L0 + el.n * dDays - el.wb) * DEG2RAD;
  const e = el.e;
  const E = M + e * Math.sin(M) * (1.0 + e * Math.cos(M));
  const xv = el.a * (Math.cos(E) - e);
  const yv = el.a * Math.sqrt(1.0 - e * e) * Math.sin(E);
  const v = Math.atan2(yv, xv);
  const r = Math.hypot(xv, yv);

  const N = el.node * DEG2RAD;
  const w = (el.wb - el.node) * DEG2RAD;
  const i = el.I * DEG2RAD;
  const vw = v + w;

  return {
    x: r * (Math.cos(N) * Math.cos(vw) - Math.sin(N) * Math.sin(vw) * Math.cos(i)),
    y: r * (Math.sin(N) * Math.cos(vw) + Math.cos(N) * Math.sin(vw) * Math.cos(i)),
    z: r * (Math.sin(vw) * Math.sin(i)),
  };
}

export function getPlanetPositions(date = new Date()) {
  const d = julianDate(date) - 2451545.0;
  const earth = _heliocentricXYZ(
    { a: 1.000001, e: 0.016709, I: 0.0, L0: 100.46435, wb: 102.94719, node: 0.0, n: 0.9856091 },
    d
  );
  const eps = (23.439 - 0.00000036 * d) * DEG2RAD;

  return PLANET_ELEMENTS.map((pl) => {
    const p = _heliocentricXYZ(pl, d);
    const gx = p.x - earth.x;
    const gy = p.y - earth.y;
    const gz = p.z - earth.z;

    const eqX = gx;
    const eqY = gy * Math.cos(eps) - gz * Math.sin(eps);
    const eqZ = gy * Math.sin(eps) + gz * Math.cos(eps);

    const raHours = normalizeHours((Math.atan2(eqY, eqX) * RAD2DEG) / 15.0);
    const dist = Math.hypot(eqX, eqY, eqZ);
    const decDeg = Math.asin(Math.max(-1.0, Math.min(1.0, eqZ / Math.max(1e-6, dist)))) * RAD2DEG;

    return {
      id: pl.id,
      name: pl.name,
      type: 'Planet',
      constellation: '',
      ra: raHours,
      dec: decDeg,
      mag: pl.mag,
      sizeArcmin: 1,
      color: pl.color,
      note: `Solar system bright planet; sharp high-speed video/burst target.`,
    };
  });
}

export function computeAltitudeProfile(raHours, decDeg, latDeg, lonDeg, baseDate = new Date()) {
  const samples = [];
  let maxAlt = -90;
  let transitTime = baseDate;
  let darkOptimalCount = 0;

  for (let i = -12; i <= 12; i++) {
    const sampleDate = new Date(baseDate.getTime() + i * 3600 * 1000);
    const { altDeg } = raDecToAltAz(raHours, decDeg, latDeg, lonDeg, sampleDate);
    const sunEq = getSunEquatorial(sampleDate);
    const sunHz = raDecToAltAz(sunEq.raHours, sunEq.decDeg, latDeg, lonDeg, sampleDate);
    if (altDeg > maxAlt) {
      maxAlt = altDeg;
      transitTime = sampleDate;
    }
    if (sunHz.altDeg < -12 && altDeg >= 30) {
      darkOptimalCount += 1;
    }
    samples.push({
      offsetHours: i,
      label: sampleDate.toTimeString().slice(0, 5),
      altDeg,
      sunAltDeg: sunHz.altDeg,
      isAstroDark: sunHz.altDeg < -18,
    });
  }

  return {
    samples,
    transitAlt: Number(maxAlt.toFixed(1)),
    transitTimeLabel: transitTime.toTimeString().slice(0, 5),
    hoursAbove30Dark: darkOptimalCount,
  };
}

export function computeSensorFovDeg(sensorWmm, sensorHmm, focalMm) {
  const f = Math.max(1.0, Number(focalMm) || 50.0);
  const wDeg = 2.0 * Math.atan(sensorWmm / (2.0 * f)) * RAD2DEG;
  const hDeg = 2.0 * Math.atan(sensorHmm / (2.0 * f)) * RAD2DEG;
  return {
    widthDeg: Number(wDeg.toFixed(2)),
    heightDeg: Number(hDeg.toFixed(2)),
    widthArcmin: Number((wDeg * 60.0).toFixed(1)),
    heightArcmin: Number((hDeg * 60.0).toFixed(1)),
  };
}

// Galactic North Pole (J2000): RA = 12h51m26s (192.85948 deg), Dec = +27.12825 deg
export function getGalacticPlanePoints(stepDeg = 6) {
  const alphaN = 192.85948 * DEG2RAD;
  const deltaN = 27.12825 * DEG2RAD;
  const l0 = 122.93192 * DEG2RAD;
  const pts = [];

  for (let lDeg = 0; lDeg <= 360; lDeg += stepDeg) {
    const l = lDeg * DEG2RAD;
    const sinDec = Math.cos(deltaN) * Math.sin(l0 - l);
    const decRad = Math.asin(Math.max(-1.0, Math.min(1.0, sinDec)));
    const y = Math.cos(l0 - l);
    const x = Math.sin(deltaN) * Math.sin(l0 - l) * -1.0;
    const sinRaDiff = Math.sin(l - l0) * 1.0; // standard equatorial rotation
    void y;
    void x;
    void sinRaDiff;
    // Direct transformation at galactic latitude b = 0:
    // sin(dec) = cos(deltaN) * cos(l - l_node)  where descending/ascending node at l=33deg
    const lonTerm = (lDeg - 32.93192) * DEG2RAD;
    const sDec = Math.cos(deltaN) * Math.sin(lonTerm);
    const dRad = Math.asin(Math.max(-1.0, Math.min(1.0, sDec)));
    const ry = Math.sin(deltaN) * Math.sin(lonTerm);
    const rx = Math.cos(lonTerm);
    const raRad = alphaN + Math.PI / 2.0 + Math.atan2(ry, rx);
    void decRad;
    pts.push({
      ra: normalizeHours((raRad * RAD2DEG) / 15.0),
      dec: dRad * RAD2DEG,
    });
  }
  return pts;
}
