/**
 * Liquid-glass material math library (shared, pure functions): three optical preset tables with Snell refraction bending,
 * prism profiles, smin blending, closed-form damped springs, and R/G/B dispersion; shared by the content script's glass engine (liquid-glass) and offline texture baking (material-maps).
 */
export type GlassPreset = 'clear' | 'prism' | 'frost';

export interface GlassOpticalPreset {
  id: GlassPreset;
  label: string;
  /** 边缘折射强度（px） */
  refract: number;
  /** 倒角宽度（px） */
  bevel: number;
  /** R/G/B 边缘色散系数（0–0.6） */
  chrom: number;
  /** 微磨砂半径（px） */
  frost: number;
  /** 135° 高光丝与焦散强度倍增 */
  spec: number;
  /** 体色不透明度基准（暗/亮由 CSS 自适应微调） */
  bodyTint: number;
  /** 光学清晰度饱和增幅（%） */
  sat: string;
  /** 大型阅读面板（如 / 命令面板）柔和雾化半径（px）与饱和度 */
  panelBlur: number;
  panelSat: string;
  /** smin 液态融合半径（px） */
  merge: number;
}

export const GLASS_PRESET_IDS: readonly GlassPreset[] = ['clear', 'prism', 'frost'];

/**
 * Kora 液态玻璃三套实机打磨光学预设（Apple Liquid Glass 规范）：
 * - clear（Apple 极清，默认）：极低磨砂 0.35px、紧致 8.5px 倒角与柔和 R/G/B 色散
 * - prism（强折射棱镜）：8px 紧致外沿高陡度折射剖面（compactPrismBend）与 0.74 高对比棱镜色散，聚焦外圈 ~3–5px 不侵占内侧文字视野
 * - frost（轻磨砂水滴）：2.15px 柔雾与稍高体色，强花底场景更护眼
 */
export const GLASS_PRESETS: Record<GlassPreset, GlassOpticalPreset> = {
  clear: { id: 'clear', label: 'Apple 极清', refract: 24, bevel: 8.5, chrom: 0.28, frost: 0.35, spec: 0.95, bodyTint: 0.17, sat: '124%', panelBlur: 14, panelSat: '128%', merge: 16 },
  prism: { id: 'prism', label: '强折射棱镜', refract: 28, bevel: 8, chrom: 0.74, frost: 0.15, spec: 1.22, bodyTint: 0.13, sat: '146%', panelBlur: 8, panelSat: '136%', merge: 24 },
  frost: { id: 'frost', label: '轻磨砂水滴', refract: 18, bevel: 13, chrom: 0.12, frost: 2.15, spec: 0.78, bodyTint: 0.30, sat: '120%', panelBlur: 22, panelSat: '122%', merge: 20 },
};

export function isGlassPreset(value: unknown): value is GlassPreset {
  return value === 'clear' || value === 'prism' || value === 'frost';
}

export function glassPresetOf(value: unknown): GlassOpticalPreset {
  return GLASS_PRESETS[isGlassPreset(value) ? value : 'clear'];
}

/**
 * Kora Squircle-Dome Snell 折射弯折函数（n = 1.5）：
 * x = clamp(edgeDepth / bevelWidth, 0, 1)；中心平坦区 x = 1 严格输出 0（零畸变）。
 */
export function snellBend(x: number): number {
  const u = 1 - Math.max(0, Math.min(1, x));
  if (u <= 0) return 0;
  const u2 = u * u;
  const base = Math.max(1e-4, 1 - u2 * u2);
  const slope = Math.min((u2 * u) / Math.sqrt(base * Math.sqrt(base)), 7.5);
  // sin(i - t), with tan(i) = slope and sin(t) = sin(i) / 1.5.
  const slope2 = slope * slope;
  return slope * (Math.sqrt(1 + (5 / 9) * slope2) - 2 / 3) / (1 + slope2);
}

const PRISM_TANH_NORM = Math.tanh(2.6);

/**
 * 强折射棱镜（prism）紧致高能边缘剖面：
 * 将光学色散集中在外圈 ~3.5px 陡肩区（u = 0.55..1.0），在 bevel * 0.75 内 C² 快速归零，
 * 避免厚棱镜带往胶囊中心拉伸而遮挡图标与文字视野。
 */
export function compactPrismBend(x: number): number {
  const u = 1 - Math.max(0, Math.min(1, x));
  if (u <= 0) return 0;
  return Math.tanh(2.6 * u * u * u) / PRISM_TANH_NORM;
}

/** Kora 表面张力平滑最小融合（smin），用于水滴分裂回收与邻近边界液态桥接。 */
export function smin(a: number, b: number, k: number): number {
  if (k <= 0.5) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + 0.5 * (b - a) / k));
  return b * (1 - h) + a * h - k * h * (1 - h);
}

const SP_Z = 0.53;
const SP_WN = 11.1;
const SP_WD = SP_WN * Math.sqrt(1 - SP_Z * SP_Z);
const SP_K = SP_Z / Math.sqrt(1 - SP_Z * SP_Z);

/**
 * Kora 闭式阻尼弹簧（z = 0.53, wn = 11.1，时长 1.25s）：
 * 纯时间闭式函数，无步长积分漂移；克制弹性回弹后稳定收敛到 1。
 */
export function koraSpring(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1.25) return 1;
  return 1 - Math.exp(-SP_Z * SP_WN * t) * (Math.cos(SP_WD * t) + SP_K * Math.sin(SP_WD * t));
}

/** 计算 Kora 物理 R/G/B 色散的三通道 SVG feDisplacementMap scale 值。 */
export function koraChromaticScales(refractPx: number, chrom: number, height: number): [number, number, number] {
  // 对极扁按钮按高度上限做温和保护，避免小尺寸控件边缘过度拉扯
  const base = Math.max(4, Math.min(refractPx, height * 0.85));
  const c = Math.max(0, Math.min(0.8, chrom));
  return [
    +(base * (1 + c)).toFixed(2),
    +base.toFixed(2),
    +(base * Math.max(0, 1 - c)).toFixed(2),
  ];
}
