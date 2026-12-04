/**
 * Compact Pure-JS ISO/IEC 18004 Byte-Mode QR Code Matrix Generator (Versions 1..10, ECC-L).
 * Renders scannable QR codes offline as crisp SVGs with zero external network calls.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Array(data.length + ecLen).fill(0);
  for (let i = 0; i < data.length; i++) res[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// [version, dataCapBytes, ecPerBlock, blocksG1, dataG1, blocksG2, dataG2, alignments]
const QR_VERSIONS_L = [
  null,
  [1, 17, 7, 1, 19, 0, 0, []],
  [2, 32, 10, 1, 34, 0, 0, [6, 18]],
  [3, 53, 15, 1, 55, 0, 0, [6, 22]],
  [4, 78, 20, 1, 80, 0, 0, [6, 26]],
  [5, 106, 26, 1, 108, 0, 0, [6, 30]],
  [6, 134, 18, 2, 68, 0, 0, [6, 34]],
  [7, 154, 20, 2, 78, 0, 0, [6, 22, 38]],
  [8, 192, 24, 2, 97, 0, 0, [6, 24, 42]],
  [9, 230, 30, 2, 116, 0, 0, [6, 26, 46]],
  [10, 271, 18, 2, 68, 2, 69, [6, 28, 50]],
];

function computeFormatBits(maskIdx) {
  // ECC L = 0b01
  const data = (0b01 << 3) | (maskIdx & 7);
  let d = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit--) {
    if ((d >> bit) & 1) {
      d ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | d) ^ 0x5412;
}

export function generateQrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text || 'astrolink')));
  let spec = null;
  for (let v = 1; v < QR_VERSIONS_L.length; v++) {
    const cap = v < 10 ? QR_VERSIONS_L[v][1] : QR_VERSIONS_L[v][1] - 1;
    if (bytes.length <= cap) {
      spec = QR_VERSIONS_L[v];
      break;
    }
  }
  if (!spec) {
    spec = QR_VERSIONS_L[10];
    bytes.length = spec[1] - 1;
  }

  const [version, , ecPerBlock, b1, d1, b2, d2, alignPos] = spec;
  const totalDataBytes = b1 * d1 + b2 * d2;

  const bits = [];
  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  // Byte mode (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, totalDataBytes * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let cw = 0;
    for (let j = 0; j < 8; j++) cw = (cw << 1) | bits[i + j];
    codewords.push(cw);
  }
  let padIdx = 0;
  while (codewords.length < totalDataBytes) {
    codewords.push(padIdx % 2 === 0 ? 0xec : 0x11);
    padIdx++;
  }

  // Split blocks & compute Reed-Solomon EC codewords
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const blk = codewords.slice(offset, offset + d1);
    offset += d1;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const blk = codewords.slice(offset, offset + d2);
    offset += d2;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, ecPerBlock));
  }

  const stream = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) stream.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      stream.push(ec[i]);
    }
  }

  const streamBits = [];
  for (const cw of stream) {
    for (let i = 7; i >= 0; i--) streamBits.push((cw >> i) & 1);
  }

  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

  const setModule = (r, c, val, isRes = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = Boolean(val);
    if (isRes) reserved[r][c] = true;
  };

  const placeFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        if (top + r < 0 || top + r >= size || left + c < 0 || left + c >= size) continue;
        const inBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const isSep = r === -1 || r === 7 || c === -1 || c === 7;
        setModule(top + r, left + c, !isSep && (inBorder || inCore), true);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const val = i % 2 === 0;
    if (!reserved[6][i]) setModule(6, i, val, true);
    if (!reserved[i][6]) setModule(i, 6, val, true);
  }

  // Alignment patterns
  for (const r of alignPos) {
    for (const c of alignPos) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const val = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setModule(r + dr, c + dc, val, true);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = true;
    if (!reserved[i][8]) reserved[i][8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
  setModule(size - 8, 8, true, true);

  // Version info for versions >= 7
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
    }
    const verBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((verBits >> i) & 1);
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setModule(a, b, bit, true);
      setModule(b, a, bit, true);
    }
  }

  // Zig-zag data placement + Mask Pattern 0 ((r + c) % 2 === 0)
  const maskIdx = 0;
  let bitPtr = 0;
  let col = size - 1;
  let up = true;
  while (col > 0) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          const rawBit = bitPtr < streamBits.length ? streamBits[bitPtr++] : 0;
          const maskedBit = (r + c) % 2 === 0 ? rawBit ^ 1 : rawBit;
          modules[r][c] = Boolean(maskedBit);
        }
      }
    }
    col -= 2;
    up = !up;
  }

  // Place format bits for ECC-L & Mask 0
  const fmt = computeFormatBits(maskIdx);
  for (let i = 0; i < 15; i++) {
    const bit = Boolean((fmt >> i) & 1);
    if (i < 6) modules[i][8] = bit;
    else if (i < 8) modules[i + 1][8] = bit;
    else modules[size - 15 + i][8] = bit;

    if (i < 8) modules[8][size - 1 - i] = bit;
    else if (i < 9) modules[8][15 - i] = bit;
    else modules[8][15 - 1 - i] = bit;
  }

  return modules;
}
