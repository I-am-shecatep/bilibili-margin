/**
 * Wallpaper data model and utilities: wallpaper metadata, stage config, parent/child iframe message protocol, storage keys,
 * blur/rate clamping, accent foreground selection, stage parent-origin whitelist, HTTPS media-URL validation, and byte formatting.
 * Shared by the content script's wallpaper layer, the settings panel, and the popup; key-name and message-protocol changes must be kept in sync across both ends.
 */
export type WallpaperKind = 'video' | 'scene-video' | 'scene-image' | 'image' | 'web' | 'url';
export type WallpaperSource = 'upload' | 'steam-431960' | 'folder' | 'url';
export type WallpaperFit = 'cover' | 'contain';
export type WallpaperRotate = 'off' | 'visit' | '5m' | '15m' | '30m';
export type WallpaperAccent = [primary: string, lightText: string, darkText: string];

export const WALLPAPER_RATES = [0.5, 0.75, 1, 1.25, 1.5] as const;
export const WALLPAPER_ROTATES: readonly WallpaperRotate[] = ['off', 'visit', '5m', '15m', '30m'];
export const WALLPAPER_ROTATE_MS: Record<Exclude<WallpaperRotate, 'off' | 'visit'>, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
};

export const BG_WALLPAPER_SUMMARY_KEY = 'margin:wallpaper-summary';
export const BG_WALLPAPER_ACCENT_KEY = 'margin:wallpaper-accent';
export const BG_WALLPAPER_REV_KEY = 'margin:wallpaper-rev';
export const WALLPAPER_AUDIO_CHANNEL = 'margin-wallpaper-audio';
export const WALLPAPER_CHANNEL = 'margin-wallpaper';
/** 取色算法版本号：升级后旧库中已缓存的偏色主色会自动重采 */
export const WALLPAPER_ACCENT_VERSION = 2;

/** Assets for the reviewed Audio Visualizer renderer. Entry identifies its original document;
 * only local media and fonts are stored. No imported code is executed. */
export interface WallpaperWebPackage {
  entry: string;
  files: Record<string, Blob>;
}

export interface WallpaperMeta {
  id: string;
  title: string;
  kind: WallpaperKind;
  source: WallpaperSource;
  workshopId?: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  url?: string;
  accent?: WallpaperAccent;
  accentVer?: number;
  /** 是否保留了完整 scene.pkg 归档包（开启 WebWallGL 实时 WebGL2 渲染，异常时显示静态封面） */
  hasScenePkg?: boolean;
  previewOnly?: boolean;
  /** 用于重新扫描时识别丢掉原场景的旧记录，以及已补齐或更换的本地源文件。 */
  sceneSourceBytes?: number;
  dependencyId?: string;
  importNote?: string;
  inRotation: boolean;
  addedAt: number;
}

export interface WallpaperSummary {
  count: number;
  activeId: string;
  activeTitle: string;
  activeKind?: WallpaperKind;
  rotationIds: string[];
}

export interface StageConfig {
  wallpaperId: string;
  blur: number;
  fit: WallpaperFit;
  rate: number;
  rotate: WallpaperRotate;
  paused: boolean;
  reducedMotion: boolean;
  fpsCap?: number;
}

export type ParentToStageMessage =
  | { margin: 'wp-config'; config: StageConfig }
  | { margin: 'wp-pause'; paused: boolean; reducedMotion: boolean; fpsCap?: number }
  | { margin: 'wp-reload' }
  | { margin: 'wp-pointer'; u: number; v: number }
  | { margin: 'wp-wake' };

export type StageToParentMessage =
  | { margin: 'wp-ready' }
  | { margin: 'wp-state'; status: 'playing' | 'paused' | 'empty' | 'error'; id?: string; title?: string; kind?: WallpaperKind; sceneFallback?: boolean; nativeScene?: boolean; reason?: string }
  | { margin: 'wp-accent'; colors: WallpaperAccent };

export function clampWallpaperBlur(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(24, Math.round(n)));
}

export function clampWallpaperRate(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  let best: number = 1;
  let dist = Infinity;
  for (const r of WALLPAPER_RATES) {
    const d = Math.abs(r - n);
    if (d < dist) { dist = d; best = r; }
  }
  return best;
}

export function isWallpaperFit(value: unknown): value is WallpaperFit {
  return value === 'cover' || value === 'contain';
}

export function isWallpaperRotate(value: unknown): value is WallpaperRotate {
  return (WALLPAPER_ROTATES as readonly string[]).includes(value as string);
}

export function isWallpaperAccent(value: unknown): value is WallpaperAccent {
  return Array.isArray(value)
    && value.length === 3
    && value.every((v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v));
}

/** 根据主题主色相对亮度自动选择可读性更高的按钮文字色（白字或深墨字），避免金黄/亮青被强压成暗泥色。 */
export function pickAccentForeground(hex: string): '#ffffff' | '#111112' {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#ffffff';
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const x = c / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  const cWhite = 1.05 / (lum + 0.05);
  const cDark = (lum + 0.05) / 0.0545; // #111112 luminance ≈ 0.0045
  return cDark > cWhite ? '#111112' : '#ffffff';
}

/** 仅放行 *.bilibili.com 顶级源与本扩展源用于 stage iframe 通信。 */
export function isAllowedStageParentOrigin(origin: string, extensionOrigin?: string): boolean {
  if (!origin) return false;
  if (extensionOrigin && origin === extensionOrigin) return true;
  return /^https:\/\/(?:[a-z0-9-]+\.)?bilibili\.com$/i.test(origin);
}

/** 仅允许无凭据的 HTTPS 媒体直链（禁止 file:/javascript:/data:）。 */
export function isSafeHttpsMediaUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
