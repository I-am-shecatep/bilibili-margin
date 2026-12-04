import { snellBend } from '../../shared/glass';

// Height-field optics adapted from Aakash Mehra's supplied LiquidGlass; gradient rim from LiquidGlassCta.
// Maps are static; backdrop content moves through them without a JS animation loop.
export function lensData(w: number, h: number, radius: number, bevel: number): Uint8ClampedArray {
  const r = Math.min(radius, w / 2, h / 2), band = Math.max(1, Math.min(bevel, h / 2, w / 2));
  const distance = (x: number, y: number) => {
    const qx = Math.abs(x) - w / 2 + r, qy = Math.abs(y) - h / 2 + r;
    return (qx > 0 && qy > 0 ? Math.hypot(qx, qy) : Math.max(qx, qy)) - r;
  };
  const phi = new Float32Array(Math.ceil(band) + 1);
  for (let i = 1; i < phi.length; i++) {
    const u = 1 - i / (phi.length - 1), denominator = (1 - u ** 4) ** .75;
    const angle = Math.atan(Math.min(denominator < 1e-6 ? 0 : u ** 3 / denominator, 8));
    phi[i] = phi[i - 1] + Math.sin(angle - Math.asin(Math.sin(angle) / 1.5));
  }
  const field = new Float32Array(w * h), data = new Uint8ClampedArray(w * h * 4);
  // The height field and clipping mask are symmetric on both axes.
  for (let y = 0; y < Math.ceil(h / 2); y++) for (let x = 0; x < Math.ceil(w / 2); x++) {
    const signedDistance = distance(x - w / 2 + .5, y - h / 2 + .5);
    const depth = Math.max(0, Math.min(phi.length - 1, -signedDistance));
    const low = Math.floor(depth), high = Math.min(low + 1, phi.length - 1);
    const topLeft = y * w + x, topRight = y * w + w - 1 - x;
    const bottomLeft = (h - 1 - y) * w + x, bottomRight = (h - 1 - y) * w + w - 1 - x;
    field[topLeft] = field[topRight] = field[bottomLeft] = field[bottomRight] = phi[low] + (phi[high] - phi[low]) * (depth - low);
    data[topLeft * 4 + 3] = data[topRight * 4 + 3] = data[bottomLeft * 4 + 3] = data[bottomRight * 4 + 3] = signedDistance > 0 ? 0 : 255;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 128;
    if (!data[i + 3]) continue;
    const x0 = Math.max(0, x - 1), x1 = Math.min(w - 1, x + 1), y0 = Math.max(0, y - 1), y1 = Math.min(h - 1, y + 1);
    const dx = (field[y * w + x1] - field[y * w + x0]) / (x1 - x0 || 1);
    const dy = (field[y1 * w + x] - field[y0 * w + x]) / (y1 - y0 || 1);
    data[i] = 128 + Math.max(-1, Math.min(1, dx * 1.35)) * 127;
    data[i + 1] = 128 + Math.max(-1, Math.min(1, dy * 1.35)) * 127;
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
const snellMax = snellBend(0);
for (let i = 0; i <= SNELL_STEPS; i++) {
  SNELL_BEND[i] = snellBend(i / SNELL_STEPS) / snellMax;
}

/**
 * Kora Squircle-Dome Snell SDF 位移贴图（n = 1.5）：
 * - 严格按圆角矩形 SDF 求外法线 N 与边缘归一化深度 u = clamp(-sdf / bevel, 0, 1)
 * - 中心平坦区（u >= 1）精确为 [128, 128, 128, 255]（100% 零畸变）
 * - 边缘倒角带按 -N * snellBend(u) 弯折取样，供 SVG feDisplacementMap 静态查表
 */
export function koraLensData(w: number, h: number, radius: number, bevel: number): Uint8ClampedArray<ArrayBuffer> {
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
      const k = SNELL_BEND[lo] + (SNELL_BEND[lo + 1] - SNELL_BEND[lo]) * (index - lo);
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
  for (let y = rows; y < h - rows; y++) {
    pixels.copyWithin(y * w, cap * w, (cap + 1) * w);
  }
  return data;
}

export function koraGlassCanvas(w: number, h: number, radius: number, bevel: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const pixels = new ImageData(koraLensData(w, h, radius, bevel), w, h);
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}
