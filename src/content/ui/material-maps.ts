/**
 * Offline baking of liquid glass height-field/displacement maps (content script; maps are static — backdrop content passes through them without a JS animation loop):
 * lensData adapts Aakash Mehra's supplied LiquidGlass (n = 1.5, exactly zero distortion at the center); koraLensData is a
 * Kora Squircle-Dome Snell SDF lookup table (prism uses a compact high-energy dispersion profile); the gradient rim comes from LiquidGlassCta.
 * Outputs are statically sampled by SVG feDisplacementMap, with symmetry + fill/copyWithin amortizing pixel cost.
 */
import { compactPrismBend, snellBend } from '../../shared/glass';

// Height-field optics adapted from Aakash Mehra's supplied LiquidGlass; gradient rim from LiquidGlassCta.
// Maps are static; backdrop content moves through them without a JS animation loop.
export function lensData(w: number, h: number, radius: number, bevel: number): Uint8ClampedArray {
  const r = Math.min(radius, w / 2, h / 2), band = Math.max(1, Math.min(bevel, h / 2, w / 2));
  const phiLen = Math.ceil(band) + 1;
  const phi = new Float32Array(phiLen);
  for (let i = 1; i < phiLen; i++) {
    const u = 1 - i / (phiLen - 1), denominator = (1 - u ** 4) ** .75;
    const angle = Math.atan(Math.min(denominator < 1e-6 ? 0 : u ** 3 / denominator, 8));
    phi[i] = phi[i - 1] + Math.sin(angle - Math.asin(Math.sin(angle) / 1.5));
  }
  const cap = Math.ceil(Math.max(r, band)) + 3;
  const rows = Math.min(Math.ceil(h / 2), cap);
  const cols = Math.min(Math.ceil(w / 2), cap);
  const hw = w / 2, hh = h / 2, ix = hw - r, iy = hh - r;
  // Only the top-edge strip (`rows`) varies along Y; replicate constant horizontal/vertical spans via fill + copyWithin.
  const topField = new Float32Array(rows * w);
  const data = new Uint8ClampedArray(w * h * 4);
  const pixels = new Uint32Array(data.buffer);
  const flatVal = phi[phiLen - 1];
  for (let y = 0; y < rows; y++) {
    const qy = Math.abs(y - hh + .5) - iy;
    const rowOff = y * w;
    for (let x = 0; x < cols; x++) {
      const qx = Math.abs(x - hw + .5) - ix;
      const sd = (qx > 0 && qy > 0 ? Math.sqrt(qx * qx + qy * qy) : (qx > qy ? qx : qy)) - r;
      const depth = Math.max(0, Math.min(phiLen - 1, -sd));
      const low = depth | 0, high = low + 1 < phiLen ? low + 1 : phiLen - 1;
      const fv = phi[low] + (phi[high] - phi[low]) * (depth - low);
      topField[rowOff + x] = topField[rowOff + w - 1 - x] = fv;
      const px32 = sd > 0 ? 0x00808080 : 0xff808080;
      pixels[y * w + x] = pixels[y * w + w - 1 - x] = pixels[(h - 1 - y) * w + x] = pixels[(h - 1 - y) * w + w - 1 - x] = px32;
    }
    if (cols < w - cols) {
      topField.fill(topField[rowOff + cols - 1], rowOff + cols, rowOff + w - cols);
      const fillPx = pixels[y * w + cols - 1];
      pixels.fill(fillPx, y * w + cols, y * w + w - cols);
      pixels.fill(fillPx, (h - 1 - y) * w + cols, (h - 1 - y) * w + w - cols);
    }
  }
  const gradRows = Math.min(Math.ceil(h / 2), cap - 1);
  const gradCols = Math.min(Math.ceil(w / 2), cap - 1);
  for (let y = 0; y < gradRows; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const invDy = 1 / ((y + 1 < h ? y + 1 : h - 1) - y0 || 1);
    const topRow = y * w, botRow = (h - 1 - y) * w;
    for (let x = 0; x < gradCols; x++) {
      const right = w - 1 - x;
      const tl = (topRow + x) * 4;
      if (!data[tl + 3]) continue;
      const x0 = x > 0 ? x - 1 : 0;
      const invDx = 1 / ((x + 1 < w ? x + 1 : w - 1) - x0 || 1);
      const dx = (topField[topRow + Math.min(w - 1, x + 1)] - topField[topRow + x0]) * invDx;
      const fDown = y + 1 < h ? (y + 1 < rows ? topField[(y + 1) * w + x] : h - 1 - (y + 1) < rows ? topField[(h - 1 - (y + 1)) * w + x] : flatVal) : topField[topRow + x];
      const dy = (fDown - topField[y0 * w + x]) * invDy;
      const rx = Math.max(-1, Math.min(1, dx * 1.35)) * 127;
      const ry = Math.max(-1, Math.min(1, dy * 1.35)) * 127;
      const tr = (topRow + right) * 4, bl = (botRow + x) * 4, br = (botRow + right) * 4;
      data[tl] = data[bl] = 128 + rx;
      data[tr] = data[br] = 128 - rx;
      if (topRow === botRow) {
        data[tl + 1] = data[tr + 1] = 128;
      } else {
        data[tl + 1] = data[tr + 1] = 128 + ry;
        data[bl + 1] = data[br + 1] = 128 - ry;
      }
    }
    if (gradCols < w - gradCols) {
      const pTop = pixels[topRow + gradCols - 1], pBot = pixels[botRow + gradCols - 1];
      pixels.fill(pTop, topRow + gradCols, topRow + w - gradCols);
      pixels.fill(pBot, botRow + gradCols, botRow + w - gradCols);
    }
  }
  const midRows = h - gradRows * 2;
  if (midRows > 0) {
    const start = gradRows * w;
    pixels.copyWithin(start, (gradRows - 1) * w, gradRows * w);
    for (let copied = 1; copied < midRows; copied <<= 1) {
      const n = Math.min(copied, midRows - copied);
      pixels.copyWithin(start + copied * w, start, start + n * w);
    }
  }
  return data;
}

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  r = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); ctx.fill();
}
export function materialCanvas(w: number, h: number, radius: number, bezel: number, profile: 'lens' | 'gradient'): HTMLCanvasElement {
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  if (profile === 'lens') { const pixels = ctx.createImageData(w, h); pixels.data.set(lensData(w, h, radius, bezel)); ctx.putImageData(pixels, 0, 0); return canvas; }
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
  const gx = ctx.createLinearGradient(0, 0, w, 0); gx.addColorStop(0, '#f00'); gx.addColorStop(1, '#000');
  ctx.fillStyle = gx; rounded(ctx, 0, 0, w, h, radius);
  const gy = ctx.createLinearGradient(0, 0, 0, h); gy.addColorStop(0, '#00f'); gy.addColorStop(1, '#000');
  ctx.globalCompositeOperation = 'difference'; ctx.fillStyle = gy; rounded(ctx, 0, 0, w, h, radius);
  const band = Math.min(16, bezel, (h - 2) / 2, (w - 2) / 2);
  ctx.globalCompositeOperation = 'source-over'; ctx.filter = `blur(${band / 2.2}px)`; ctx.fillStyle = '#808080';
  rounded(ctx, band, band, w - band * 2, h - band * 2, Math.max(0, radius - band)); ctx.filter = 'none';
  return canvas;
}

const SNELL_STEPS = 4096;
const SNELL_BEND = new Float32Array(SNELL_STEPS + 1);
const PRISM_BEND = new Float32Array(SNELL_STEPS + 1);
const snellMax = snellBend(0);
for (let i = 0; i <= SNELL_STEPS; i++) {
  const x = i / SNELL_STEPS;
  SNELL_BEND[i] = snellBend(x) / snellMax;
  PRISM_BEND[i] = compactPrismBend(x);
}

/**
 * Kora Squircle-Dome Snell SDF 位移贴图（n = 1.5）：
 * - 严格按圆角矩形 SDF 求外法线 N 与边缘归一化深度 u = clamp(-sdf / bevel, 0, 1)
 * - 中心平坦区（u >= 1）精确为 [128, 128, 128, 255]（100% 零畸变）
 * - 边缘倒角带按 -N * bend(u) 弯折取样（prism=true 时走紧致高能色散剖面），供 SVG feDisplacementMap 静态查表
 */
export function koraLensData(w: number, h: number, radius: number, bevel: number, prism = false): Uint8ClampedArray<ArrayBuffer> {
  const lut = prism ? PRISM_BEND : SNELL_BEND;
  const data = new Uint8ClampedArray(w * h * 4);
  const r = Math.min(radius, w / 2, h / 2);
  const band = Math.max(2, Math.min(bevel, w / 2, h / 2));
  const cx = w / 2;
  const cy = h / 2;
  const ix = w / 2 - r;
  const iy = h / 2 - r;
  const cap = Math.ceil(Math.max(r, band));
  const rows = Math.min(Math.ceil(cy), cap + 1);
  const cols = Math.min(Math.ceil(cx), cap + 1);
  const spanEnd = w - cols;
  const pixels = new Uint32Array(data.buffer);

  for (let y = 0; y < rows; y++) {
    const py = cy - y - .5, qy = py - iy;
    const top = y * w, bottom = (h - 1 - y) * w;
    for (let x = 0; x < cols; x++) {
      const px = cx - x - .5, qx = px - ix;
      const len = qx > 0 && qy > 0 ? Math.hypot(qx, qy) : 0;
      const depth = r - (len || Math.max(qx, qy));
      const right = w - 1 - x;
      if (depth < 0 || depth >= band) {
        // Packed RGBA on little-endian browser targets.
        pixels[top + x] = pixels[top + right] = pixels[bottom + x] = pixels[bottom + right] =
          depth < 0 ? 0x00808080 : 0xff808080;
        continue;
      }
      const index = (depth / band) * SNELL_STEPS;
      const lo = Math.floor(index);
      const k = lut[lo] + (lut[lo + 1] - lut[lo]) * (index - lo);
      const dx = (len ? qx / len : Number(qx > qy && px > 0)) * k * 127;
      const dy = (len ? qy / len : Number(qy >= qx && py > 0)) * k * 127;
      const leftR = Math.round(128 + dx), rightR = Math.round(128 - dx);
      const topG = 0xff800000 | (Math.round(128 + dy) << 8);
      const bottomG = 0xff800000 | (Math.round(128 - dy) << 8);
      pixels[top + x] = topG | leftR;
      pixels[top + right] = topG | rightR;
      pixels[bottom + x] = bottomG | leftR;
      pixels[bottom + right] = bottomG | rightR;
    }
    // Past the corner and bevel, the profile is constant across the span.
    if (cols < spanEnd) {
      pixels.fill(pixels[top + cap], top + cols, top + spanEnd);
      pixels.fill(pixels[bottom + cap], bottom + cols, bottom + spanEnd);
    }
  }
  const midRows = h - rows * 2;
  if (midRows > 0) {
    const start = rows * w;
    pixels.copyWithin(start, cap * w, (cap + 1) * w);
    for (let copied = 1; copied < midRows; copied <<= 1) {
      const n = Math.min(copied, midRows - copied);
      pixels.copyWithin(start + copied * w, start, start + n * w);
    }
  }
  return data;
}

export function koraGlassCanvas(w: number, h: number, radius: number, bevel: number, prism = false): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const pixels = new ImageData(koraLensData(w, h, radius, bevel, prism), w, h);
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}
