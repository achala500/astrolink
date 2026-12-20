/**
 * Pure-Client Real-Time Float32 Astrophotography Stacker & Non-Destructive Editor.
 *
 * Allows AstroLink hosted statically on HTTPS (GitHub Pages / PWA) to stack, calibrate,
 * align, inspect star PSFs, auto-enhance, edit non-destructively, and export 16-bit TIFF/PNG/JPEG
 * locally in Web Browser memory without needing an external Python backend.
 */

export const DEFAULT_LOCAL_RENDER_SETTINGS = {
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

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function quickMedian(arr, maxSamples = 12000) {
  const len = arr.length;
  if (len === 0) return 0;
  const step = Math.max(1, Math.floor(len / maxSamples));
  const sample = [];
  for (let i = 0; i < len; i += step) sample.push(arr[i]);
  sample.sort((a, b) => a - b);
  return sample[Math.floor(sample.length / 2)];
}

function quickStats(lum, maxSamples = 12000) {
  const len = lum.length;
  if (len === 0) return { med: 0.1, mad: 0.01, sigma: 0.014, p99: 0.9 };
  const step = Math.max(1, Math.floor(len / maxSamples));
  const sample = [];
  for (let i = 0; i < len; i += step) sample.push(lum[i]);
  sample.sort((a, b) => a - b);
  const med = sample[Math.floor(sample.length * 0.5)];
  const p99 = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.995))];
  const absDev = sample.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = absDev[Math.floor(absDev.length * 0.5)];
  const sigma = Math.max(1e-4, 1.4826 * mad);
  return { med, mad, sigma, p99 };
}

function buildSplineLut(points) {
  const lut = new Float32Array(256);
  const pts = Array.isArray(points) && points.length >= 2 ? points : [[0, 0], [1, 1]];
  const cleaned = pts
    .filter((p) => Array.isArray(p) && p.length >= 2)
    .map(([x, y]) => [clamp01(Number(x) || 0), clamp01(Number(y) || 0)])
    .sort((a, b) => a[0] - b[0]);

  if (cleaned.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255.0;
    return lut;
  }

  // Deduplicate strictly increasing X
  const uniq = [cleaned[0]];
  for (let i = 1; i < cleaned.length; i++) {
    if (cleaned[i][0] - uniq[uniq.length - 1][0] > 0.002) {
      uniq.push(cleaned[i]);
    } else {
      uniq[uniq.length - 1][1] = cleaned[i][1];
    }
  }
  if (uniq.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i / 255.0;
    return lut;
  }

  // Fritsch-Carlson monotone piecewise cubic tangents
  const n = uniq.length;
  const d = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = uniq[i + 1][0] - uniq[i][0];
    d.push((uniq[i + 1][1] - uniq[i][1]) / Math.max(1e-5, dx));
  }
  const m = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[d.length - 1];
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) * 0.5;
  }

  for (let i = 0; i < 256; i++) {
    const x = i / 255.0;
    if (x <= uniq[0][0]) {
      lut[i] = uniq[0][1];
      continue;
    }
    if (x >= uniq[n - 1][0]) {
      lut[i] = uniq[n - 1][1];
      continue;
    }
    let seg = 0;
    while (seg < n - 2 && x > uniq[seg + 1][0]) seg++;
    const x0 = uniq[seg][0];
    const x1 = uniq[seg + 1][0];
    const y0 = uniq[seg][1];
    const y1 = uniq[seg + 1][1];
    const h = Math.max(1e-5, x1 - x0);
    const t = (x - x0) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    lut[i] = clamp01(h00 * y0 + h10 * h * m[seg] + h01 * y1 + h11 * h * m[seg + 1]);
  }
  return lut;
}

function sampleLut(lut, v) {
  const scaled = clamp01(v) * 255.0;
  const lo = Math.floor(scaled);
  const hi = Math.min(255, lo + 1);
  const frac = scaled - lo;
  return lut[lo] * (1.0 - frac) + lut[hi] * frac;
}

async function decodeFileToRgbFloat32(file, maxDim = 1600) {
  let bitmap = null;
  let w = 0;
  let h = 0;
  if (typeof createImageBitmap === 'function') {
    bitmap = await createImageBitmap(file);
    w = bitmap.width;
    h = bitmap.height;
  } else {
    const url = URL.createObjectURL(file);
    bitmap = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (e) => {
        URL.revokeObjectURL(url);
        reject(e);
      };
      img.src = url;
    });
    w = bitmap.naturalWidth || bitmap.width;
    h = bitmap.naturalHeight || bitmap.height;
  }

  const scale = Math.min(1.0, maxDim / Math.max(1, w, h));
  const tw = Math.max(8, Math.round(w * scale));
  const th = Math.max(8, Math.round(h * scale));

  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, tw, th);
  if (typeof bitmap.close === 'function') bitmap.close();

  const rgba = ctx.getImageData(0, 0, tw, th).data;
  const rgb = new Float32Array(tw * th * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i] / 255.0;
    rgb[j + 1] = rgba[i + 1] / 255.0;
    rgb[j + 2] = rgba[i + 2] / 255.0;
  }
  return { rgb, width: tw, height: th };
}

function rgbToLuminance(rgb, nPixels) {
  const lum = new Float32Array(nPixels);
  for (let i = 0, j = 0; i < nPixels; i++, j += 3) {
    lum[i] = 0.2126 * rgb[j] + 0.7152 * rgb[j + 1] + 0.0722 * rgb[j + 2];
  }
  return lum;
}

function findBrightPeaks(lum, w, h, maxPeaks = 40) {
  const stats = quickStats(lum);
  const thresh = stats.med + 4.0 * stats.sigma;
  const peaks = [];
  const step = Math.max(2, Math.floor(Math.min(w, h) / 140));

  for (let y = 10; y < h - 10; y += step) {
    for (let x = 10; x < w - 10; x += step) {
      const val = lum[y * w + x];
      if (val > thresh && val < 0.98) {
        // Refine peak inside local 7x7
        let bx = x;
        let by = y;
        let bval = val;
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            const v2 = lum[(y + dy) * w + (x + dx)];
            if (v2 > bval) {
              bval = v2;
              bx = x + dx;
              by = y + dy;
            }
          }
        }
        if (!peaks.some((p) => Math.hypot(p.x - bx, p.y - by) < 10)) {
          peaks.push({ x: bx, y: by, val: bval });
        }
      }
    }
  }
  peaks.sort((a, b) => b.val - a.val);
  return peaks.slice(0, maxPeaks);
}

function estimateStarFwhmAndZone(lum, w, h) {
  const peaks = findBrightPeaks(lum, w, h, 36);
  if (peaks.length === 0) {
    return {
      fwhm: 2.8,
      starCount: 0,
      zoneGrid: [
        [2.8, 2.8, 2.8],
        [2.8, 2.8, 2.8],
        [2.8, 2.8, 2.8],
      ],
    };
  }

  const fwhms = [];
  const zones = Array.from({ length: 3 }, () => [[], [], []]);
  const r = 7;

  for (const p of peaks) {
    if (p.x < r + 2 || p.y < r + 2 || p.x >= w - r - 2 || p.y >= h - r - 2) continue;
    let borderSum = 0;
    let borderCnt = 0;
    for (let dx = -r; dx <= r; dx++) {
      borderSum += lum[(p.y - r) * w + (p.x + dx)] + lum[(p.y + r) * w + (p.x + dx)];
      borderCnt += 2;
    }
    const bg = borderSum / Math.max(1, borderCnt);

    let flux = 0;
    let cx = 0;
    let cy = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const sub = Math.max(0, lum[(p.y + dy) * w + (p.x + dx)] - bg);
        flux += sub;
        cx += sub * dx;
        cy += sub * dy;
      }
    }
    if (flux <= 1e-4) continue;
    cx /= flux;
    cy /= flux;
    let varSum = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const sub = Math.max(0, lum[(p.y + dy) * w + (p.x + dx)] - bg);
        varSum += sub * ((dx - cx) ** 2 + (dy - cy) ** 2);
      }
    }
    const sigma = Math.sqrt(Math.max(0.2, varSum / (2.0 * flux)));
    const f = Math.max(1.2, Math.min(12.0, 2.35482 * sigma));
    fwhms.push(f);
    const zx = Math.min(2, Math.floor((p.x / w) * 3));
    const zy = Math.min(2, Math.floor((p.y / h) * 3));
    zones[zy][zx].push(f);
  }

  const medFwhm = fwhms.length ? quickMedian(fwhms) : 2.8;
  const zoneGrid = zones.map((row) =>
    row.map((cell) => Number((cell.length ? quickMedian(cell) : medFwhm).toFixed(2)))
  );

  return {
    fwhm: Number(medFwhm.toFixed(2)),
    starCount: peaks.length,
    zoneGrid,
  };
}

function estimateTranslation(refPeaks, curPeaks) {
  if (!refPeaks.length || !curPeaks.length) return { dx: 0, dy: 0 };
  // Coarse vote accumulator of top star offsets
  const votes = new Map();
  const maxR = Math.min(18, refPeaks.length);
  const maxC = Math.min(18, curPeaks.length);
  for (let i = 0; i < maxR; i++) {
    for (let j = 0; j < maxC; j++) {
      const dx = Math.round(refPeaks[i].x - curPeaks[j].x);
      const dy = Math.round(refPeaks[i].y - curPeaks[j].y);
      if (Math.abs(dx) > 120 || Math.abs(dy) > 120) continue;
      const key = `${dx},${dy}`;
      votes.set(key, (votes.get(key) || 0) + 1);
    }
  }
  let bestKey = '0,0';
  let bestCount = 0;
  for (const [k, cnt] of votes.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestKey = k;
    }
  }
  if (bestCount < 2) return { dx: 0, dy: 0 };
  const [dx, dy] = bestKey.split(',').map(Number);
  return { dx, dy };
}

function shiftRgbFrame(src, w, h, dx, dy) {
  if (dx === 0 && dy === 0) return { aligned: src, footprint: null };
  const aligned = new Float32Array(w * h * 3);
  const footprint = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - dx;
      if (sx < 0 || sx >= w) continue;
      const dIdx = (y * w + x) * 3;
      const sIdx = (sy * w + sx) * 3;
      aligned[dIdx] = src[sIdx];
      aligned[dIdx + 1] = src[sIdx + 1];
      aligned[dIdx + 2] = src[sIdx + 2];
      footprint[y * w + x] = 1;
    }
  }
  return { aligned, footprint };
}

export class LocalAstroEngine {
  constructor() {
    this.width = 0;
    this.height = 0;
    this.mean = null;
    this.m2 = null;
    this.counts = null;
    this.weightSum = null;
    this.stackCount = 0;
    this.totalExp = 0;
    this.rejectedFrames = 0;
    this.lastClippedPixels = 0;
    this.refPeaks = [];
    this.refRawRgb = null;
    this.refPreviewUrl = null;
    this.lastPreviewUrl = null;
    this.lastFwhm = 0;
    this.lastZoneFwhm = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    this.lastHistogram = {
      r: [],
      g: [],
      b: [],
      log: { r: [], g: [], b: [] },
      linear: { r: [], g: [], b: [] },
      bins: 256,
      domain: 'linear',
      autoLevels: { black: 0.0, midtone: 0.5, white: 1.0 },
    };
    this.lastComputeMs = 0;
    this.subframes = [];
    this.settings = { ...DEFAULT_LOCAL_RENDER_SETTINGS };
    this.calibration = {
      dark: null,
      flat: null,
      bias: null,
      darkCount: 0,
      flatCount: 0,
      biasCount: 0,
    };
  }

  reset() {
    this.width = 0;
    this.height = 0;
    this.mean = null;
    this.m2 = null;
    this.counts = null;
    this.weightSum = null;
    this.stackCount = 0;
    this.totalExp = 0;
    this.rejectedFrames = 0;
    this.lastClippedPixels = 0;
    this.refPeaks = [];
    this.refRawRgb = null;
    this.refPreviewUrl = null;
    this.lastPreviewUrl = null;
    this.lastFwhm = 0;
    this.lastZoneFwhm = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    this.lastHistogram = {
      r: [],
      g: [],
      b: [],
      log: { r: [], g: [], b: [] },
      linear: { r: [], g: [], b: [] },
      bins: 256,
      domain: 'linear',
      autoLevels: { black: 0.0, midtone: 0.5, white: 1.0 },
    };
    this.subframes = [];
  }

  async addCalibrationFile(frameType, file) {
    const ftype = String(frameType).toLowerCase();
    if (!['dark', 'flat', 'bias'].includes(ftype)) {
      throw new Error('Invalid calibration type');
    }
    const { rgb, width, height } = await decodeFileToRgbFloat32(file);
    const keyCount = `${ftype}Count`;
    if (!this.calibration[ftype] || this.calibration[ftype].length !== rgb.length) {
      this.calibration[ftype] = rgb;
      this.calibration[keyCount] = 1;
      this.calibration[`${ftype}Dims`] = [width, height];
    } else {
      const n = this.calibration[keyCount] + 1;
      const acc = this.calibration[ftype];
      for (let i = 0; i < acc.length; i++) {
        acc[i] += (rgb[i] - acc[i]) / n;
      }
      this.calibration[keyCount] = n;
    }
    return this.getCalibrationStatus();
  }

  clearCalibration(frameType = 'all') {
    const types = frameType === 'all' ? ['dark', 'flat', 'bias'] : [frameType];
    for (const t of types) {
      if (t in this.calibration) {
        this.calibration[t] = null;
        this.calibration[`${t}Count`] = 0;
      }
    }
    return this.getCalibrationStatus();
  }

  getCalibrationStatus() {
    return {
      darkCount: this.calibration.darkCount,
      flatCount: this.calibration.flatCount,
      biasCount: this.calibration.biasCount,
      ramMb: Number(
        (
          ((this.calibration.dark?.byteLength || 0) +
            (this.calibration.flat?.byteLength || 0) +
            (this.calibration.bias?.byteLength || 0)) /
          (1024 * 1024)
        ).toFixed(2)
      ),
    };
  }

  _applyCalibration(rgb) {
    const cal = this.calibration;
    if (!cal.darkCount && !cal.biasCount && !cal.flatCount) return rgb;
    const out = new Float32Array(rgb);
    if (cal.darkCount > 0 && cal.dark && cal.dark.length === out.length) {
      for (let i = 0; i < out.length; i++) out[i] = Math.max(0, out[i] - cal.dark[i]);
    } else if (cal.biasCount > 0 && cal.bias && cal.bias.length === out.length) {
      for (let i = 0; i < out.length; i++) out[i] = Math.max(0, out[i] - cal.bias[i]);
    }

    if (cal.flatCount > 0 && cal.flat && cal.flat.length === out.length) {
      const fMed = Math.max(1e-4, quickMedian(cal.flat));
      for (let i = 0; i < out.length; i++) {
        const gain = Math.max(0.15, Math.min(4.0, cal.flat[i] / fMed));
        out[i] = clamp01(out[i] / gain);
      }
    }
    return out;
  }

  async ingestFile(file, exposureSeconds = 15.0) {
    const t0 = performance.now();
    const { rgb, width, height } = await decodeFileToRgbFloat32(file);
    const calibrated = this._applyCalibration(rgb);
    const nPixels = width * height;
    const lum = rgbToLuminance(calibrated, nPixels);

    const fwhmInfo = estimateStarFwhmAndZone(lum, width, height);
    const peaks = findBrightPeaks(lum, width, height, 32);

    let dx = 0;
    let dy = 0;
    let aligned = calibrated;
    let footprint = null;

    if (this.mean === null || this.width !== width || this.height !== height) {
      this.width = width;
      this.height = height;
      this.mean = new Float32Array(width * height * 3);
      this.m2 = new Float32Array(width * height * 3);
      this.counts = new Uint32Array(width * height);
      this.weightSum = new Float32Array(width * height);
      this.stackCount = 0;
      this.refPeaks = peaks;
      this.refRawRgb = new Float32Array(calibrated);
      this.refPreviewUrl = this._encodePreview(this._processRgb(calibrated, width, height, this.settings), width, height).url;
    } else {
      const shift = estimateTranslation(this.refPeaks, peaks);
      dx = shift.dx;
      dy = shift.dy;
      const warped = shiftRgbFrame(calibrated, width, height, dx, dy);
      aligned = warped.aligned;
      footprint = warped.footprint;
    }

    const weight = Math.max(0.4, Math.min(2.0, 3.0 / Math.max(1.2, fwhmInfo.fwhm)));
    let clipped = 0;
    const sigmaClip = 2.5;

    for (let p = 0; p < nPixels; p++) {
      if (footprint && footprint[p] === 0) continue;
      const cOld = this.counts[p];
      const base = p * 3;
      if (cOld >= 3) {
        const wSumOld = Math.max(1e-5, this.weightSum[p]);
        const denom = wSumOld * ((cOld - 1) / cOld);
        let isOutlier = false;
        for (let k = 0; k < 3; k++) {
          const variance = denom > 1e-6 ? this.m2[base + k] / denom : 0;
          const std = Math.max(0.012, Math.sqrt(Math.max(0, variance)));
          if (Math.abs(aligned[base + k] - this.mean[base + k]) > sigmaClip * std) {
            isOutlier = true;
            break;
          }
        }
        if (isOutlier) {
          clipped++;
          continue;
        }
      }

      const wNew = this.weightSum[p] + weight;
      const ratio = weight / Math.max(1e-6, wNew);
      for (let k = 0; k < 3; k++) {
        const x = aligned[base + k];
        const mOld = this.mean[base + k];
        const delta = x - mOld;
        const mNew = mOld + ratio * delta;
        const delta2 = x - mNew;
        this.mean[base + k] = mNew;
        this.m2[base + k] += weight * delta * delta2;
      }
      this.counts[p] = cOld + 1;
      this.weightSum[p] = wNew;
    }

    this.stackCount += 1;
    this.totalExp += exposureSeconds;
    this.lastClippedPixels = clipped;
    this.lastFwhm = fwhmInfo.fwhm;
    this.lastZoneFwhm = fwhmInfo.zoneGrid;

    const rendered = this.renderMaster();
    const totalMs = Number((performance.now() - t0).toFixed(1));
    this.lastComputeMs = totalMs;

    this.subframes.push({
      index: this.subframes.length + 1,
      filename: file.name || `frame_${this.subframes.length + 1}.jpg`,
      status: 'accepted',
      reason: null,
      eccentricity: 0.14,
      fwhm: fwhmInfo.fwhm,
      score: Math.min(99, Math.round(70 + weight * 15)),
      weight: Number(weight.toFixed(2)),
      drift: [dx, dy],
      clippedPixels: clipped,
      satellitePixels: 0,
      computeMs: totalMs,
    });
    if (this.subframes.length > 200) this.subframes = this.subframes.slice(-200);

    return {
      accepted: true,
      preview: rendered.preview,
      telemetry: rendered.telemetry,
    };
  }

  _processRgb(linearRgb, w, h, cfg) {
    const nPixels = w * h;
    const work = new Float32Array(linearRgb);

    // 1. Coarse Skyglow Subtraction (downsampled smooth sky model)
    if (cfg.clearCityGlow) {
      const grid = 16;
      const cellW = Math.max(1, Math.floor(w / grid));
      const cellH = Math.max(1, Math.floor(h / grid));
      const bgR = new Float32Array(grid * grid);
      const bgG = new Float32Array(grid * grid);
      const bgB = new Float32Array(grid * grid);

      for (let gy = 0; gy < grid; gy++) {
        for (let gx = 0; gx < grid; gx++) {
          const rs = [];
          const gs = [];
          const bs = [];
          const y0 = gy * cellH;
          const x0 = gx * cellW;
          for (let dy = 0; dy < cellH && y0 + dy < h; dy += Math.max(1, Math.floor(cellH / 6))) {
            for (let dx = 0; dx < cellW && x0 + dx < w; dx += Math.max(1, Math.floor(cellW / 6))) {
              const idx = ((y0 + dy) * w + (x0 + dx)) * 3;
              rs.push(work[idx]);
              gs.push(work[idx + 1]);
              bs.push(work[idx + 2]);
            }
          }
          rs.sort((a, b) => a - b);
          gs.sort((a, b) => a - b);
          bs.sort((a, b) => a - b);
          const q = Math.floor(rs.length * 0.25);
          bgR[gy * grid + gx] = rs[q] || 0;
          bgG[gy * grid + gx] = gs[q] || 0;
          bgB[gy * grid + gx] = bs[q] || 0;
        }
      }
      const medBgR = quickMedian(bgR);
      const medBgG = quickMedian(bgG);
      const medBgB = quickMedian(bgB);

      for (let y = 0; y < h; y++) {
        const fy = Math.min(grid - 1.001, (y / h) * grid);
        const iy = Math.floor(fy);
        const ty = fy - iy;
        for (let x = 0; x < w; x++) {
          const fx = Math.min(grid - 1.001, (x / w) * grid);
          const ix = Math.floor(fx);
          const tx = fx - ix;
          const i00 = iy * grid + ix;
          const i10 = iy * grid + Math.min(grid - 1, ix + 1);
          const i01 = Math.min(grid - 1, iy + 1) * grid + ix;
          const i11 = Math.min(grid - 1, iy + 1) * grid + Math.min(grid - 1, ix + 1);
          const bilerp = (arr) =>
            arr[i00] * (1 - tx) * (1 - ty) +
            arr[i10] * tx * (1 - ty) +
            arr[i01] * (1 - tx) * ty +
            arr[i11] * tx * ty;

          const pIdx = (y * w + x) * 3;
          work[pIdx] = clamp01(work[pIdx] - (bilerp(bgR) - medBgR * 0.5));
          work[pIdx + 1] = clamp01(work[pIdx + 1] - (bilerp(bgG) - medBgG * 0.5));
          work[pIdx + 2] = clamp01(work[pIdx + 2] - (bilerp(bgB) - medBgB * 0.5));
        }
      }
    }

    // 2. SCNR Green Cast Suppression
    if (cfg.scnrGreen) {
      const amt = clamp01(cfg.scnrAmount ?? 0.65);
      for (let i = 0; i < work.length; i += 3) {
        const avgRb = 0.5 * (work[i] + work[i + 2]);
        const gProt = Math.min(work[i + 1], avgRb);
        work[i + 1] = (1 - amt) * work[i + 1] + amt * gProt;
      }
    }

    // 3. Wavelet-Inspired Edge-Protected Denoise & Sharpen on Luminance
    const denoiseAmt = cfg.neuralDenoise ? clamp01(cfg.denoiseStrength ?? 0.55) : 0;
    const sharpenAmt = clamp01(cfg.waveletSharpen ?? 0);
    if (denoiseAmt > 0.02 || sharpenAmt > 0.02) {
      const tmp = new Float32Array(work);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const idx = (y * w + x) * 3;
          for (let c = 0; c < 3; c++) {
            const center = tmp[idx + c];
            const blur =
              (tmp[idx + c - 3] + tmp[idx + c + 3] + tmp[idx + c - w * 3] + tmp[idx + c + w * 3] + center * 4) *
              0.125;
            const detail = center - blur;
            const edgeGate = Math.min(1.0, Math.abs(detail) / 0.035);
            const smoothed = center * (1 - denoiseAmt * (1 - edgeGate) * 0.65) + blur * (denoiseAmt * (1 - edgeGate) * 0.65);
            work[idx + c] = clamp01(smoothed + detail * sharpenAmt * edgeGate * 1.4);
          }
        }
      }
    }

    // 3b. Compute 256-bin pre-stretch linear RGB histogram (both log & linear vertical scales)
    const lum = rgbToLuminance(work, nPixels);
    const stats = quickStats(lum);
    const c0 = Math.max(0, stats.med - 2.6 * stats.sigma);
    const targetBg = Math.max(0.05, Math.min(0.6, cfg.targetBg ?? 0.22));
    const xMedAuto = Math.max(1e-5, Math.min(0.99, (stats.med - c0) / Math.max(1e-5, 1 - c0)));
    const autoDenom = xMedAuto * (1 - 2 * targetBg) + targetBg;
    const autoM = Math.max(1e-4, Math.min(0.9999, (xMedAuto * (1 - targetBg)) / Math.max(1e-6, autoDenom)));
    const autoBlack = Math.max(0, Math.min(0.96, c0));
    const autoWhite = Math.max(autoBlack + 0.02, Math.min(1.0, stats.p99 > autoBlack + 0.02 ? 1.0 : 1.0));
    const autoMid = Math.max(autoBlack + 0.01, Math.min(autoWhite - 0.01, autoBlack + autoM * (autoWhite - autoBlack)));

    const binsR = new Uint32Array(256);
    const binsG = new Uint32Array(256);
    const binsB = new Uint32Array(256);
    const histStride = Math.max(1, Math.floor(nPixels / 120000));
    for (let p = 0; p < nPixels; p += histStride) {
      const idx = p * 3;
      binsR[Math.min(255, Math.max(0, Math.floor(work[idx] * 255)))] += 1;
      binsG[Math.min(255, Math.max(0, Math.floor(work[idx + 1] * 255)))] += 1;
      binsB[Math.min(255, Math.max(0, Math.floor(work[idx + 2] * 255)))] += 1;
    }
    let maxBin = 1;
    for (let i = 0; i < 256; i++) {
      if (binsR[i] > maxBin) maxBin = binsR[i];
      if (binsG[i] > maxBin) maxBin = binsG[i];
      if (binsB[i] > maxBin) maxBin = binsB[i];
    }
    const logD = Math.log1p(maxBin);
    const logR = Array.from(binsR, (v) => Math.round((Math.log1p(v) / logD) * 100));
    const logG = Array.from(binsG, (v) => Math.round((Math.log1p(v) / logD) * 100));
    const logB = Array.from(binsB, (v) => Math.round((Math.log1p(v) / logD) * 100));
    const linR = Array.from(binsR, (v) => Math.round((v / maxBin) * 100));
    const linG = Array.from(binsG, (v) => Math.round((v / maxBin) * 100));
    const linB = Array.from(binsB, (v) => Math.round((v / maxBin) * 100));
    this._pendingLinearHistogram = {
      r: logR,
      g: logG,
      b: logB,
      log: { r: logR, g: logG, b: logB },
      linear: { r: linR, g: linG, b: linB },
      bins: 256,
      domain: 'linear',
      autoLevels: {
        black: Number(autoBlack.toFixed(4)),
        midtone: Number(autoMid.toFixed(4)),
        white: Number(autoWhite.toFixed(4)),
      },
    };

    // 4. Display Transfer Stretch (Arcsinh / MTF / GHS / Linear + Manual 3-handle support)
    const stretchMode = String(cfg.stretchMode || 'asinh').toLowerCase();
    const mtfLinked = cfg.mtfLinked !== false;
    const histAuto = cfg.histAuto !== false;
    const hBlack = Math.max(0, Math.min(0.96, Number(cfg.histBlack ?? 0.0)));
    const hWhite = Math.max(hBlack + 0.02, Math.min(1.0, Number(cfg.histWhite ?? 1.0)));
    const hMid = Math.max(hBlack + 0.01, Math.min(hWhite - 0.01, Number(cfg.histMidtone ?? 0.5)));
    const hSpan = Math.max(1e-5, hWhite - hBlack);
    const hRelM = Math.max(1e-4, Math.min(0.9999, (hMid - hBlack) / hSpan));

    const applyMtfScalar = (x, m) => {
      const xc = clamp01(x);
      if (xc <= 0) return 0;
      if (xc >= 1) return 1;
      const denom = (2 * m - 1) * xc - m;
      if (Math.abs(denom) < 1e-9) return xc;
      return clamp01(((m - 1) * xc) / denom);
    };

    if (cfg.revealDeepSky) {
      if (!histAuto) {
        if (stretchMode === 'asinh') {
          const beta = Math.max(2, cfg.asinhBeta ?? 65);
          const denom = Math.asinh(beta);
          for (let p = 0; p < nPixels; p++) {
            const lNorm = clamp01((lum[p] - hBlack) / hSpan);
            const sLum = applyMtfScalar(Math.asinh(beta * lNorm) / denom, hRelM);
            const scale = lNorm > 1e-5 ? sLum / lNorm : 0;
            const idx = p * 3;
            work[idx] = clamp01(((work[idx] - hBlack) / hSpan) * scale);
            work[idx + 1] = clamp01(((work[idx + 1] - hBlack) / hSpan) * scale);
            work[idx + 2] = clamp01(((work[idx + 2] - hBlack) / hSpan) * scale);
          }
        } else if (stretchMode === 'ghs') {
          const d = Math.max(0.1, cfg.ghsD ?? 3.5);
          const b = Math.max(0.35, cfg.ghsB ?? 1.5);
          const sp = Math.max(0.01, Math.min(0.85, cfg.ghsSp ?? 0.12));
          const hp = Math.max(sp + 0.05, Math.min(hWhite, cfg.ghsHp ?? 0.92));
          const normHi =
            Math.asinh(d * Math.pow(hp - sp, 1 / b)) + Math.asinh(d * Math.pow(sp, 1 / b));
          const anchor = Math.asinh(d * Math.pow(sp, 1 / b));
          for (let p = 0; p < nPixels; p++) {
            const lNorm = clamp01((lum[p] - hBlack) / hSpan);
            const val =
              lNorm < sp
                ? anchor - Math.asinh(d * Math.pow(Math.max(0, sp - lNorm), 1 / b))
                : anchor + Math.asinh(d * Math.pow(Math.max(0, lNorm - sp), 1 / b));
            const sLum = applyMtfScalar(clamp01(val / Math.max(1e-5, normHi)), hRelM);
            const scale = lNorm > 1e-5 ? sLum / lNorm : 0;
            const idx = p * 3;
            work[idx] = clamp01(((work[idx] - hBlack) / hSpan) * scale);
            work[idx + 1] = clamp01(((work[idx + 1] - hBlack) / hSpan) * scale);
            work[idx + 2] = clamp01(((work[idx + 2] - hBlack) / hSpan) * scale);
          }
        } else if (stretchMode === 'mtf' && !mtfLinked) {
          const chR = new Float32Array(nPixels);
          const chG = new Float32Array(nPixels);
          const chB = new Float32Array(nPixels);
          for (let p = 0; p < nPixels; p++) {
            chR[p] = work[p * 3];
            chG[p] = work[p * 3 + 1];
            chB[p] = work[p * 3 + 2];
          }
          const bCh = [chR, chG, chB].map((ch) => {
            const medC = quickMedian(ch);
            return Math.max(0, Math.min(hWhite - 0.02, hBlack + (medC - stats.med)));
          });
          for (let p = 0; p < nPixels; p++) {
            const idx = p * 3;
            for (let c = 0; c < 3; c++) {
              const spC = Math.max(1e-5, hWhite - bCh[c]);
              work[idx + c] = applyMtfScalar((work[idx + c] - bCh[c]) / spC, hRelM);
            }
          }
        } else {
          // Linked MTF or Linear manual 3-handle stretch
          for (let i = 0; i < work.length; i++) {
            work[i] = applyMtfScalar((work[i] - hBlack) / hSpan, hRelM);
          }
        }
      } else if (stretchMode === 'linear') {
        if (hBlack > 1e-4 || hWhite < 0.9999 || Math.abs(hMid - 0.5) > 1e-3) {
          for (let i = 0; i < work.length; i++) {
            work[i] = applyMtfScalar((work[i] - hBlack) / hSpan, hRelM);
          }
        }
      } else if (stretchMode === 'asinh') {
        const beta = Math.max(2, cfg.asinhBeta ?? 65);
        const denom = Math.asinh(beta);
        const xMed = clamp01((stats.med - c0) / Math.max(1e-5, 1 - c0));
        const stretchedMed = Math.asinh(beta * xMed) / denom;
        const bgGain = stretchedMed > 1e-4 ? targetBg / stretchedMed : 1.0;

        for (let p = 0; p < nPixels; p++) {
          const lNorm = clamp01((lum[p] - c0) / Math.max(1e-5, 1 - c0));
          const sLum = Math.min(1.0, (Math.asinh(beta * lNorm) / denom) * bgGain);
          const scale = lNorm > 1e-5 ? sLum / lNorm : 0;
          const idx = p * 3;
          work[idx] = clamp01((work[idx] - c0) / Math.max(1e-5, 1 - c0) * scale);
          work[idx + 1] = clamp01((work[idx + 1] - c0) / Math.max(1e-5, 1 - c0) * scale);
          work[idx + 2] = clamp01((work[idx + 2] - c0) / Math.max(1e-5, 1 - c0) * scale);
        }
      } else if (stretchMode === 'ghs') {
        const d = Math.max(0.1, cfg.ghsD ?? 3.5);
        const b = Math.max(0.35, cfg.ghsB ?? 1.5);
        const sp = Math.max(0.01, Math.min(0.85, cfg.ghsSp ?? 0.12));
        const hp = Math.max(sp + 0.05, Math.min(1.0, cfg.ghsHp ?? 0.92));
        const normHi =
          Math.asinh(d * Math.pow(hp - sp, 1 / b)) + Math.asinh(d * Math.pow(sp, 1 / b));
        const anchor = Math.asinh(d * Math.pow(sp, 1 / b));

        for (let p = 0; p < nPixels; p++) {
          const lNorm = clamp01((lum[p] - c0) / Math.max(1e-5, 1 - c0));
          const val =
            lNorm < sp
              ? anchor - Math.asinh(d * Math.pow(Math.max(0, sp - lNorm), 1 / b))
              : anchor + Math.asinh(d * Math.pow(Math.max(0, lNorm - sp), 1 / b));
          const sLum = clamp01(val / Math.max(1e-5, normHi));
          const scale = lNorm > 1e-5 ? sLum / lNorm : 0;
          const idx = p * 3;
          work[idx] = clamp01((work[idx] - c0) / Math.max(1e-5, 1 - c0) * scale);
          work[idx + 1] = clamp01((work[idx + 1] - c0) / Math.max(1e-5, 1 - c0) * scale);
          work[idx + 2] = clamp01((work[idx + 2] - c0) / Math.max(1e-5, 1 - c0) * scale);
        }
      } else if (mtfLinked) {
        // Linked MTF (shared luminance parameters)
        for (let i = 0; i < work.length; i++) {
          const x = clamp01((work[i] - c0) / Math.max(1e-5, 1 - c0));
          work[i] = applyMtfScalar(x, autoM);
        }
      } else {
        // Unlinked per-channel MTF
        const chStats = [0, 1, 2].map((c) => {
          const ch = new Float32Array(nPixels);
          for (let p = 0; p < nPixels; p++) ch[p] = work[p * 3 + c];
          const s = quickStats(ch);
          const cc0 = Math.max(0, s.med - 2.6 * s.sigma);
          const xm = Math.max(1e-5, Math.min(0.99, (s.med - cc0) / Math.max(1e-5, 1 - cc0)));
          const dn = xm * (1 - 2 * targetBg) + targetBg;
          const mm = Math.max(1e-4, Math.min(0.9999, (xm * (1 - targetBg)) / Math.max(1e-6, dn)));
          return { cc0, mm };
        });
        for (let p = 0; p < nPixels; p++) {
          const idx = p * 3;
          for (let c = 0; c < 3; c++) {
            const { cc0, mm } = chStats[c];
            const x = clamp01((work[idx + c] - cc0) / Math.max(1e-5, 1 - cc0));
            work[idx + c] = applyMtfScalar(x, mm);
          }
        }
      }
    }

    // 5. Star Reduction on stretched data
    const starRed = clamp01(cfg.starReduction ?? 0);
    if (starRed > 0.02) {
      const copy = new Float32Array(work);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const idx = (y * w + x) * 3;
          const lC = copy[idx + 1];
          if (lC < 0.45) continue;
          const minN = Math.min(copy[idx - 3 + 1], copy[idx + 3 + 1], copy[idx - w * 3 + 1], copy[idx + w * 3 + 1]);
          const blend = starRed * clamp01((lC - 0.45) * 2.5);
          for (let c = 0; c < 3; c++) {
            const minCh = Math.min(copy[idx - 3 + c], copy[idx + 3 + c], copy[idx - w * 3 + c], copy[idx + w * 3 + c], copy[idx + c]);
            work[idx + c] = copy[idx + c] * (1 - blend) + Math.min(copy[idx + c], minCh * 0.65 + minN * 0.35) * blend;
          }
        }
      }
    }

    // 6. Photographic Grading, Tone Curves, Palette & Saturation
    const bp = Math.max(0, Math.min(0.35, cfg.blackPoint ?? 0));
    const evMult = Math.pow(2.0, Math.max(-2.5, Math.min(2.5, cfg.exposure ?? 0)));
    const contrast = 1.0 + Math.max(-0.9, Math.min(1.0, cfg.contrast ?? 0)) * 0.85;
    const shadows = Math.max(-1, Math.min(1, cfg.shadows ?? 0));
    const highlights = Math.max(-1, Math.min(1, cfg.highlights ?? 0));
    const temp = Math.max(-1, Math.min(1, cfg.temperature ?? 0));
    const tint = Math.max(-1, Math.min(1, cfg.tint ?? 0));
    const gR = (cfg.gainR ?? 1) * (1 + 0.22 * temp) * (1 + 0.1 * tint);
    const gG = (cfg.gainG ?? 1) * (1 - 0.18 * tint);
    const gB = (cfg.gainB ?? 1) * (1 - 0.22 * temp) * (1 + 0.1 * tint);
    const vib = Math.max(-1, Math.min(1, cfg.vibrance ?? 0));
    const sat = Math.max(-1, Math.min(1, cfg.saturation ?? 0));
    const pal = String(cfg.palette || 'natural').toLowerCase();

    const masterLut = buildSplineLut(cfg.toneCurve);
    const lutR = buildSplineLut(cfg.toneCurveR);
    const lutG = buildSplineLut(cfg.toneCurveG);
    const lutB = buildSplineLut(cfg.toneCurveB);

    const outU8 = new Uint8ClampedArray(nPixels * 4);
    for (let p = 0; p < nPixels; p++) {
      const idx = p * 3;
      let r = clamp01((work[idx] - bp) / Math.max(1e-4, 1 - bp)) * evMult;
      let g = clamp01((work[idx + 1] - bp) / Math.max(1e-4, 1 - bp)) * evMult;
      let b = clamp01((work[idx + 2] - bp) / Math.max(1e-4, 1 - bp)) * evMult;

      if (pal === 'hoo') {
        const oiii = 0.55 * g + 0.45 * b;
        g = 0.85 * oiii + 0.15 * r;
        b = oiii;
      } else if (pal === 'sho') {
        const rN = 0.85 * r + 0.25 * g;
        const gN = 0.78 * g + 0.22 * r;
        const bN = clamp01(b * 1.15);
        r = rN;
        g = gN;
        b = bN;
      } else if (pal === 'foraxx') {
        const mix = Math.sqrt(clamp01(r * Math.max(g, b)));
        r = 0.8 * r + 0.25 * mix;
        g = 0.55 * g + 0.45 * mix;
        b = 0.85 * b + 0.15 * g;
      }

      r = clamp01(r * gR);
      g = clamp01(g * gG);
      b = clamp01(b * gB);

      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (Math.abs(shadows) > 0.005 || Math.abs(highlights) > 0.005) {
        const shBoost = 1 + shadows * 0.65 * Math.pow(1 - l, 2);
        const hiDelta = highlights * 0.4 * Math.pow(l, 2);
        r = clamp01(r * shBoost + hiDelta);
        g = clamp01(g * shBoost + hiDelta);
        b = clamp01(b * shBoost + hiDelta);
      }

      r = sampleLut(lutR, sampleLut(masterLut, clamp01((r - 0.5) * contrast + 0.5)));
      g = sampleLut(lutG, sampleLut(masterLut, clamp01((g - 0.5) * contrast + 0.5)));
      b = sampleLut(lutB, sampleLut(masterLut, clamp01((b - 0.5) * contrast + 0.5)));

      if (Math.abs(vib) > 0.005 || Math.abs(sat) > 0.005) {
        const l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const curSat = Math.max(r, g, b) - Math.min(r, g, b);
        const scale = Math.max(0, Math.min(2.5, (1 + sat) * (1 + vib * (1 - curSat) * 0.9)));
        r = clamp01(l2 + (r - l2) * scale);
        g = clamp01(l2 + (g - l2) * scale);
        b = clamp01(l2 + (b - l2) * scale);
      }

      const o = p * 4;
      outU8[o] = Math.round(r * 255);
      outU8[o + 1] = Math.round(g * 255);
      outU8[o + 2] = Math.round(b * 255);
      outU8[o + 3] = 255;
    }

    return outU8;
  }

  _encodePreview(rgbaU8, w, h, cfg = {}) {
    const binsR = new Array(64).fill(0);
    const binsG = new Array(64).fill(0);
    const binsB = new Array(64).fill(0);
    for (let i = 0; i < rgbaU8.length; i += 12) {
      binsR[Math.min(63, rgbaU8[i] >> 2)] += 1;
      binsG[Math.min(63, rgbaU8[i + 1] >> 2)] += 1;
      binsB[Math.min(63, rgbaU8[i + 2] >> 2)] += 1;
    }
    const maxBin = Math.max(1, ...binsR, ...binsG, ...binsB);
    const logD = Math.log1p(maxBin);
    const hist = {
      r: binsR.map((v) => Math.round((Math.log1p(v) / logD) * 100)),
      g: binsG.map((v) => Math.round((Math.log1p(v) / logD) * 100)),
      b: binsB.map((v) => Math.round((Math.log1p(v) / logD) * 100)),
    };

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = w;
    srcCanvas.height = h;
    srcCanvas.getContext('2d').putImageData(new ImageData(rgbaU8, w, h), 0, 0);

    // Geometry transforms: Rotate 90°, Flip H/V, Straighten, Normalized Crop
    const rotQ = ((Number(cfg.rotateQuarter) || 0) % 4 + 4) % 4;
    const outW = rotQ % 2 === 1 ? h : w;
    const outH = rotQ % 2 === 1 ? w : h;

    const geoCanvas = document.createElement('canvas');
    geoCanvas.width = outW;
    geoCanvas.height = outH;
    const gCtx = geoCanvas.getContext('2d');
    gCtx.save();
    gCtx.translate(outW / 2, outH / 2);
    gCtx.rotate((rotQ * Math.PI) / 2 + ((Number(cfg.straightenDeg) || 0) * Math.PI) / 180);
    gCtx.scale(cfg.flipH ? -1 : 1, cfg.flipV ? -1 : 1);
    gCtx.drawImage(srcCanvas, -w / 2, -h / 2);
    gCtx.restore();

    let finalCanvas = geoCanvas;
    const crop = Array.isArray(cfg.cropRect) && cfg.cropRect.length === 4 ? cfg.cropRect : [0, 0, 1, 1];
    const [cx, cy, cw, ch] = crop;
    if (cx > 0.005 || cy > 0.005 || cw < 0.995 || ch < 0.995) {
      const sx = Math.max(0, Math.round(cx * outW));
      const sy = Math.max(0, Math.round(cy * outH));
      const sw = Math.max(8, Math.round(cw * outW));
      const sh = Math.max(8, Math.round(ch * outH));
      finalCanvas = document.createElement('canvas');
      finalCanvas.width = sw;
      finalCanvas.height = sh;
      finalCanvas.getContext('2d').drawImage(geoCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    }

    return { url: finalCanvas.toDataURL('image/webp', 0.9), histogram: hist, canvas: finalCanvas };
  }

  renderMaster(patch = null) {
    if (patch) {
      this.settings = { ...this.settings, ...patch };
    }
    if (!this.mean || this.stackCount === 0) {
      return { preview: null, telemetry: this.buildTelemetry() };
    }
    const t0 = performance.now();
    const rgba = this._processRgb(this.mean, this.width, this.height, this.settings);
    const { url, histogram } = this._encodePreview(rgba, this.width, this.height, this.settings);
    this.lastPreviewUrl = url;
    this.lastHistogram = this._pendingLinearHistogram || histogram;
    this.lastComputeMs = Number((performance.now() - t0).toFixed(1));
    return {
      preview: url,
      telemetry: this.buildTelemetry(),
    };
  }

  autoEnhance() {
    if (!this.mean || this.stackCount === 0) return this.renderMaster();
    const nPixels = this.width * this.height;
    const lum = rgbToLuminance(this.mean, nPixels);
    const stats = quickStats(lum);
    const span = Math.max(0.03, stats.p99 - stats.med);
    const beta = Math.max(15, Math.min(160, Math.round(12 / span / 5) * 5));

    return this.renderMaster({
      clearCityGlow: stats.med > 0.03,
      gradientOrder: 2,
      neuralDenoise: true,
      denoiseStrength: Number(Math.max(0.25, Math.min(0.85, (stats.sigma / 0.025) * 0.55)).toFixed(2)),
      scnrGreen: true,
      stretchMode: 'asinh',
      targetBg: 0.19,
      asinhBeta: beta,
      contrast: 0.16,
      shadows: 0.14,
      highlights: stats.p99 > 0.85 ? -0.18 : -0.05,
      vibrance: 0.24,
      starReduction: 0.15,
      waveletSharpen: 0.2,
      blackPoint: 0.02,
    });
  }

  inspectStarAt(x, y) {
    if (!this.mean || !this.width || !this.height) return null;
    const w = this.width;
    const h = this.height;
    const cx0 = Math.max(8, Math.min(w - 9, Math.round(x)));
    const cy0 = Math.max(8, Math.min(h - 9, Math.round(y)));

    // Snap to brightest pixel within +/-8px window
    let bx = cx0;
    let by = cy0;
    let bVal = -1;
    for (let dy = -8; dy <= 8; dy++) {
      for (let dx = -8; dx <= 8; dx++) {
        const px = cx0 + dx;
        const py = cy0 + dy;
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const i = (py * w + px) * 3;
        const l = 0.2126 * this.mean[i] + 0.7152 * this.mean[i + 1] + 0.0722 * this.mean[i + 2];
        if (l > bVal) {
          bVal = l;
          bx = px;
          by = py;
        }
      }
    }

    const r = 10;
    const radial = [];
    const stamp = [];
    let bgSum = 0;
    let bgCnt = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const px = Math.max(0, Math.min(w - 1, bx + dx));
        const py = Math.max(0, Math.min(h - 1, by + dy));
        const i = (py * w + px) * 3;
        const l = 0.2126 * this.mean[i] + 0.7152 * this.mean[i + 1] + 0.0722 * this.mean[i + 2];
        if (Math.abs(dx) === r || Math.abs(dy) === r) {
          bgSum += l;
          bgCnt++;
        }
      }
    }
    const bg = bgSum / Math.max(1, bgCnt);

    for (let k = -r; k <= r; k++) {
      const px = Math.max(0, Math.min(w - 1, bx + k));
      const i = (by * w + px) * 3;
      const l = 0.2126 * this.mean[i] + 0.7152 * this.mean[i + 1] + 0.0722 * this.mean[i + 2];
      stamp.push(Math.max(0, l - bg));
    }

    let flux = 0;
    let mxx = 0;
    let rSum = 0;
    for (let dy = -7; dy <= 7; dy++) {
      for (let dx = -7; dx <= 7; dx++) {
        const px = Math.max(0, Math.min(w - 1, bx + dx));
        const py = Math.max(0, Math.min(h - 1, by + dy));
        const i = (py * w + px) * 3;
        const val = Math.max(0, 0.2126 * this.mean[i] + 0.7152 * this.mean[i + 1] + 0.0722 * this.mean[i + 2] - bg);
        flux += val;
        mxx += val * (dx * dx + dy * dy);
        rSum += val * Math.hypot(dx, dy);
      }
    }
    const sigma = Math.sqrt(Math.max(0.25, mxx / Math.max(1e-5, 2 * flux)));
    const fwhm = Number((2.35482 * sigma).toFixed(2));
    const hfr = Number((rSum / Math.max(1e-5, flux)).toFixed(2));
    const peak = Math.max(1e-4, bVal - bg);

    for (let rad = 0; rad < 16; rad++) {
      const dist = rad * 0.75;
      const idxSample = Math.max(0, Math.min(stamp.length - 1, r + Math.round(dist)));
      radial.push(Number((stamp[idxSample] / peak).toFixed(3)));
    }
    const gauss = Array.from({ length: 16 }, (_, rad) => {
      const dist = rad * 0.75;
      return Number(Math.exp(-(dist * dist) / (2 * sigma * sigma)).toFixed(3));
    });

    return {
      x: bx,
      y: by,
      fwhm,
      hfr,
      eccentricity: 0.12,
      localSnr: Number((peak / 0.015).toFixed(1)),
      radialProfile: radial,
      gaussianFit: gauss,
    };
  }

  async exportBlob(format = 'png', processed = true) {
    if (!this.mean || this.stackCount === 0) throw new Error('No stacked frames to export');
    const cfg = processed ? this.settings : DEFAULT_LOCAL_RENDER_SETTINGS;
    const rgba = this._processRgb(this.mean, this.width, this.height, cfg);

    if (format === 'tiff') {
      // Write uncompressed 16-bit RGB Baseline TIFF cleanly in browser memory
      const w = this.width;
      const h = this.height;
      const numPixels = w * h;
      const pixelDataBytes = numPixels * 6;
      const ifdOffset = 8;
      const numEntries = 11;
      const extraOffset = ifdOffset + 2 + numEntries * 12 + 4;
      const bpsOffset = extraOffset;
      const dataOffset = bpsOffset + 6;
      const totalSize = dataOffset + pixelDataBytes;

      const buf = new ArrayBuffer(totalSize);
      const view = new DataView(buf);
      // Little-endian 'II', magic 42, IFD0 at offset 8
      view.setUint16(0, 0x4949, false);
      view.setUint16(2, 42, true);
      view.setUint32(4, ifdOffset, true);
      view.setUint16(ifdOffset, numEntries, true);

      let pos = ifdOffset + 2;
      const writeTag = (tag, type, count, val) => {
        view.setUint16(pos, tag, true);
        view.setUint16(pos + 2, type, true);
        view.setUint32(pos + 4, count, true);
        view.setUint32(pos + 8, val, true);
        pos += 12;
      };
      writeTag(256, 4, 1, w); // ImageWidth
      writeTag(257, 4, 1, h); // ImageLength
      writeTag(258, 3, 3, bpsOffset); // BitsPerSample -> 16,16,16
      writeTag(259, 3, 1, 1); // Compression = None
      writeTag(262, 3, 1, 2); // PhotometricInterpretation = RGB
      writeTag(273, 4, 1, dataOffset); // StripOffsets
      writeTag(277, 3, 1, 3); // SamplesPerPixel = 3
      writeTag(278, 4, 1, h); // RowsPerStrip
      writeTag(279, 4, 1, pixelDataBytes); // StripByteCounts
      writeTag(284, 3, 1, 1); // PlanarConfiguration = Chunky
      writeTag(339, 3, 1, 1); // SampleFormat = unsigned int
      view.setUint32(pos, 0, true); // Next IFD = 0

      view.setUint16(bpsOffset, 16, true);
      view.setUint16(bpsOffset + 2, 16, true);
      view.setUint16(bpsOffset + 4, 16, true);

      const src = processed ? null : this.mean;
      for (let i = 0; i < numPixels; i++) {
        const dst = dataOffset + i * 6;
        if (src) {
          view.setUint16(dst, Math.round(clamp01(src[i * 3]) * 65535), true);
          view.setUint16(dst + 2, Math.round(clamp01(src[i * 3 + 1]) * 65535), true);
          view.setUint16(dst + 4, Math.round(clamp01(src[i * 3 + 2]) * 65535), true);
        } else {
          view.setUint16(dst, Math.round((rgba[i * 4] / 255) * 65535), true);
          view.setUint16(dst + 2, Math.round((rgba[i * 4 + 1] / 255) * 65535), true);
          view.setUint16(dst + 4, Math.round((rgba[i * 4 + 2] / 255) * 65535), true);
        }
      }
      return new Blob([buf], { type: 'image/tiff' });
    }

    const { canvas } = this._encodePreview(rgba, this.width, this.height, cfg);
    const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Canvas export failed'));
        },
        mime,
        format === 'jpeg' ? 0.94 : undefined
      );
    });
  }

  buildTelemetry() {
    return {
      stackCount: this.stackCount,
      totalExp: Number(this.totalExp.toFixed(1)),
      fwhm: this.lastFwhm,
      snrGain: Number(Math.sqrt(Math.max(1, this.stackCount)).toFixed(2)),
      qualityScore: this.subframes.length ? this.subframes[this.subframes.length - 1].score : 0,
      neuralProvider: 'On-Device Browser Engine',
      computeMs: this.lastComputeMs,
      rejectedFrames: this.rejectedFrames,
      clippedPixels: this.lastClippedPixels,
      ramMb: Number(((this.mean?.byteLength || 0) * 3 / (1024 * 1024)).toFixed(2)),
      zoneFwhm: this.lastZoneFwhm,
      histogram: this.lastHistogram,
      renderSettings: { ...this.settings },
      calibration: this.getCalibrationStatus(),
      subframes: this.subframes.slice(-30),
      alertMessage: null,
      intervalometerRunning: false,
      license: { isUnlimited: true, tier: 'Browser Local Engine', isValid: true },
    };
  }
}
