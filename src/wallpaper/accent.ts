/**
 * Wallpaper accent-color extraction and generation (pure-function library, no side effects): perceptual color picking from RGBA samples / media frames
 * (36 hue-bucket voting, center-focus weighting, multi-frame merging that skips intro fades), generating a [primary, lightText, darkText] triplet
 * that meets WCAG AA contrast, shared by the manager page, stage, and scanner.
 */
import { pickAccentForeground, type WallpaperAccent } from '../shared/wallpaper';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 125, 168];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function srgbLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

const SRGB_LIN = new Float64Array(256);
for (let i = 0; i < 256; i++) SRGB_LIN[i] = srgbLinear(i);
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function relativeLuminance(rgb: [number, number, number]): number {
  const lin = (c: number) => {
    const ic = clamp(Math.round(c), 0, 255);
    return SRGB_LIN[ic];
  };
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}

const lumRgb = (r: number, g: number, b: number) => 0.2126 * SRGB_LIN[r] + 0.7152 * SRGB_LIN[g] + 0.0722 * SRGB_LIN[b];
const LUM_LIGHT = lumRgb(0xf5, 0xf4, 0xf1);
const LUM_DARK = lumRgb(0x1a, 0x1a, 0x1c);
const LUM_INK = lumRgb(0x11, 0x11, 0x12);

export function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(hexToRgb(a));
  const l2 = relativeLuminance(hexToRgb(b));
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h * 360, s, l];
}

function hslChannel(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360;
  if (s <= 0) {
    const v = Math.round(clamp(l, 0, 1) * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hslChannel(p, q, hn + 1 / 3) * 255),
    Math.round(hslChannel(p, q, hn) * 255),
    Math.round(hslChannel(p, q, hn - 1 / 3) * 255),
  ];
}

/** 保持色相和饱和度，通过二分亮度把颜色钳位到目标对比度（≥ targetRatio）。 */
function tuneForContrastLum(h: number, s: number, baseL: number, bgLum: number, targetRatio: number, darker: boolean): string {
  const hn = ((h % 360) + 360) % 360 / 360;
  let lo = darker ? 0.14 : baseL;
  let hi = darker ? baseL : 0.88;
  const defL = darker ? 0.24 : 0.78;
  const dq = defL < 0.5 ? defL * (1 + s) : defL + s - defL * s, dp = 2 * defL - dq;
  let br = (hslChannel(dp, dq, hn + 1 / 3) * 255 + 0.5) | 0;
  let bg = (hslChannel(dp, dq, hn) * 255 + 0.5) | 0;
  let bb = (hslChannel(dp, dq, hn - 1 / 3) * 255 + 0.5) | 0;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) * 0.5;
    const q = mid < 0.5 ? mid * (1 + s) : mid + s - mid * s, p = 2 * mid - q;
    const cr = (hslChannel(p, q, hn + 1 / 3) * 255 + 0.5) | 0;
    const cg = (hslChannel(p, q, hn) * 255 + 0.5) | 0;
    const cb = (hslChannel(p, q, hn - 1 / 3) * 255 + 0.5) | 0;
    const l = lumRgb(cr, cg, cb);
    const ratio = ((l > bgLum ? l : bgLum) + 0.05) / ((l < bgLum ? l : bgLum) + 0.05);
    if (ratio >= targetRatio) {
      br = cr; bg = cg; bb = cb;
      if (darker) lo = mid; else hi = mid;
    } else {
      if (darker) hi = mid; else lo = mid;
    }
  }
  return `#${HEX[br]}${HEX[bg]}${HEX[bb]}`;
}

/**
 * 根据提取出的 RGB 生成兼顾真实色相与 WCAG AA 可读性的三色组：
 * [primary(按钮与高亮主色，配 pickAccentForeground 自动选白/深墨字), lightText(浅底强调字), darkText(暗底强调字)]。
 */
export function buildWallpaperAccent(rgb: [number, number, number]): WallpaperAccent {
  const [h, rawS, rawL] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const s = rawS < 0.10 ? 0.16 : clamp(rawS * 1.1, 0.34, 0.86);

  // 保留真实鲜活度：高明度色相（金黄/亮绿/青蓝）不再被硬压成暗泥色，按钮字由 pickAccentForeground 自动选深墨字
  const targetL = clamp(rawL, 0.44, 0.62);
  const [pr, pg, pb] = hslToRgb(h, s, targetL);
  const pLum = lumRgb(pr, pg, pb);
  const darkFg = (pLum + 0.05) / 0.0545 > 1.05 / (pLum + 0.05);
  const fgLum = darkFg ? LUM_INK : 1;
  const cr = ((pLum > fgLum ? pLum : fgLum) + 0.05) / ((pLum < fgLum ? pLum : fgLum) + 0.05);
  let primary = cr < 4.55
    ? (darkFg ? tuneForContrastLum(h, s, targetL, LUM_INK, 4.6, false) : tuneForContrastLum(h, s, targetL, 1, 4.55, true))
    : `#${HEX[pr]}${HEX[pg]}${HEX[pb]}`;
  // Preserve exact foreground check consistency for boundary luminance values
  const bestFg = pickAccentForeground(primary);
  if (contrastRatio(primary, bestFg) < 4.55) {
    primary = bestFg === '#111112'
      ? tuneForContrastLum(h, s, targetL, LUM_INK, 4.6, false)
      : tuneForContrastLum(h, s, targetL, 1, 4.55, true);
  }

  // 浅色主题强调文字：在 #f5f4f1 画布上对比度 ≥ 4.65:1
  const lightText = tuneForContrastLum(h, clamp(s, 0.36, 0.86), 0.50, LUM_LIGHT, 4.65, true);
  // 暗色主题强调文字：在 #1a1a1c 卡片表面上对比度 ≥ 4.8:1
  const darkText = tuneForContrastLum(h, clamp(s * 0.96, 0.36, 0.84), 0.56, LUM_DARK, 4.8, false);
  return [primary, lightText, darkText];
}

/**
 * 感知色度加权主色采样（v2）：
 * - 用真实 RGB 色度 C = (max - min) / 255 与 HSV 饱和度替代 HSL 饱和度，根治暗部阴影饱和度虚高把金黄/亮红主体淹没成暗青绿的问题；
 * - 对画面中心 65% 焦点区加权，避开暗角/纯黑背景；
 * - 36 色相桶（10° 精度）+ 相邻桶融合，支持多帧合并投票（跳过视频片头淡入）。
 */
export function extractAccentFromRgbaSamples(
  samples: { rgba: Uint8ClampedArray | Uint8Array; width?: number; height?: number }[],
): WallpaperAccent {
  const BUCKETS = 36;
  const weights = new Float64Array(BUCKETS);
  const sumR = new Float64Array(BUCKETS);
  const sumG = new Float64Array(BUCKETS);
  const sumB = new Float64Array(BUCKETS);

  let totalWeight = 0;
  let fallbackR = 0, fallbackG = 0, fallbackB = 0, fallbackW = 0;

  for (const sample of samples) {
    const rgba = sample.rgba;
    const totalPx = Math.floor(rgba.length / 4);
    const w = sample.width && sample.height ? sample.width : Math.round(Math.sqrt(totalPx));
    const h = sample.width && sample.height ? sample.height : Math.max(1, Math.round(totalPx / Math.max(1, w)));

    for (let px = 0; px < totalPx; px++) {
      const i = px * 4;
      const a = rgba[i + 3];
      if (a < 128) continue;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const rn = r / 255, gn = g / 255, bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      const d = max - min; // 真实 RGB 色度（暗部极小，亮部高饱和极大）

      // 中心主体微加权：避开四周黑边/暗角主导取色
      const x = px % w;
      const y = (px - x) / w;
      const nx = w > 1 ? Math.abs((x / (w - 1)) * 2 - 1) : 0;
      const ny = h > 1 ? Math.abs((y / (h - 1)) * 2 - 1) : 0;
      const spatial = nx <= 0.68 && ny <= 0.68 ? 1.45 : 0.85;

      // 兜底平均也偏重明亮可见像素，防止全黑背景拉黑均值
      const visW = (0.1 + max) * spatial;
      fallbackR += r * visW;
      fallbackG += g * visW;
      fallbackB += b * visW;
      fallbackW += visW;

      // 忽略暗泥阴影（V < 0.16）和灰白无彩色（C < 0.08）
      if (max < 0.16 || d < 0.08) continue;
      const hsvSat = d / max;
      if (hsvSat < 0.14) continue;

      let hue = 0;
      if (max === rn) hue = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      else if (max === gn) hue = ((bn - rn) / d + 2) * 60;
      else hue = ((rn - gn) / d + 4) * 60;

      // 亮度惩罚仅针对接近纯白过曝（min > 0.90），不再打压金黄/橙/青高光主体
      const highlightFactor = min > 0.88 ? Math.max(0.25, (1 - min) / 0.12) : 1;
      const vividWeight = d * d * hsvSat * (0.18 + 0.82 * max) * highlightFactor * spatial;
      if (vividWeight < 0.002) continue;

      const idx = Math.floor(((hue % 360) + 360) % 360 / (360 / BUCKETS)) % BUCKETS;
      weights[idx] += vividWeight;
      sumR[idx] += r * vividWeight;
      sumG[idx] += g * vividWeight;
      sumB[idx] += b * vividWeight;
      totalWeight += vividWeight;
    }
  }

  if (totalWeight <= 0) {
    if (fallbackW <= 0) return ['#007da8', '#006a91', '#60c7ed'];
    return buildWallpaperAccent([fallbackR / fallbackW, fallbackG / fallbackW, fallbackB / fallbackW]);
  }

  let bestIdx = 0;
  for (let i = 1; i < BUCKETS; i++) {
    if (weights[i] > weights[bestIdx]) bestIdx = i;
  }
  // 融合相邻两个 10° 色相桶消除边界量化跳变
  const prev = (bestIdx + BUCKETS - 1) % BUCKETS;
  const next = (bestIdx + 1) % BUCKETS;
  const wt = weights[bestIdx] + weights[prev] * 0.35 + weights[next] * 0.35;
  const r = (sumR[bestIdx] + sumR[prev] * 0.35 + sumR[next] * 0.35) / wt;
  const g = (sumG[bestIdx] + sumG[prev] * 0.35 + sumG[next] * 0.35) / wt;
  const b = (sumB[bestIdx] + sumB[prev] * 0.35 + sumB[next] * 0.35) / wt;
  return buildWallpaperAccent([r, g, b]);
}

export function extractAccentFromRgba(rgba: Uint8ClampedArray | Uint8Array, width?: number, height?: number): WallpaperAccent {
  return extractAccentFromRgbaSamples([{ rgba, width, height }]);
}

/** 判断像素缓冲是否包含可见（非全透明）像素，避免把未解码视频首帧误算成兜底色。 */
export function hasOpaquePixels(rgba: Uint8ClampedArray | Uint8Array): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= 128) return true;
  }
  return false;
}

/** 采样 48×48 RGBA 帧缓冲并计算色度活跃度（用于视频多帧择优）。 */
export function sampleMediaFrame(source: CanvasImageSource): { rgba: Uint8ClampedArray; width: number; height: number; energy: number } | null {
  try {
    const size = 48;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, size, size);
    const rgba = ctx.getImageData(0, 0, size, size).data;
    if (!hasOpaquePixels(rgba)) return null;
    let energy = 0;
    for (let i = 0; i + 3 < rgba.length; i += 4) {
      if (rgba[i + 3] < 128) continue;
      const r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      energy += (max - min) * max + max * 0.08;
    }
    return { rgba, width: size, height: size, energy };
  } catch {
    return null;
  }
}

/** 从浏览器已解码的图片 / 视频帧 / ImageBitmap 做 48×48 离屏采样。 */
export function extractAccentFromMedia(source: CanvasImageSource): WallpaperAccent | null {
  const sampled = sampleMediaFrame(source);
  if (!sampled) return null;
  return extractAccentFromRgba(sampled.rgba, sampled.width, sampled.height);
}

/** 解析 Wallpaper Engine `project.json` 中的 `schemecolor`（形如 `"0.12 0.45 0.88"`）作为保底色。 */
export function accentFromWeSchemeColor(raw: unknown): WallpaperAccent | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const scale = parts.every((n) => n >= 0 && n <= 1) ? 255 : 1;
  return buildWallpaperAccent([parts[0] * scale, parts[1] * scale, parts[2] * scale]);
}
