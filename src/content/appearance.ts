/**
 * MARGIN · Global appearance: applies the accent color and glass texture as documentElement CSS variables (--margin-*) and data attributes.
 * Shared by every entry (main.ts, courses.ts, ...); the wallpaper accent is synced and cached via chrome.storage and the margin:wallpaper-accent event.
 */
import type { Settings } from '../shared/settings';
import { BG_WALLPAPER_ACCENT_KEY, isWallpaperAccent, pickAccentForeground, type WallpaperAccent } from '../shared/wallpaper';

let cachedWallpaperAccent: WallpaperAccent | null = null;
let lastSettings: Settings | null = null;
let lastActive = false;
let subscribed = false;

function ensureAccentSync(): void {
  if (subscribed) return;
  subscribed = true;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get(BG_WALLPAPER_ACCENT_KEY).then((r) => {
      const val = r[BG_WALLPAPER_ACCENT_KEY];
      if (isWallpaperAccent(val)) {
        cachedWallpaperAccent = val;
        if (lastSettings?.accent === 'wallpaper') applyAppearance(lastSettings, lastActive);
      }
    }).catch(() => {});
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area !== 'local' || !changes[BG_WALLPAPER_ACCENT_KEY]) return;
      const next = changes[BG_WALLPAPER_ACCENT_KEY].newValue;
      cachedWallpaperAccent = isWallpaperAccent(next) ? next : null;
      if (lastSettings?.accent === 'wallpaper') applyAppearance(lastSettings, lastActive);
    });
  }
  if (typeof addEventListener === 'function') {
    addEventListener('margin:wallpaper-accent', (e) => {
      const next = (e as CustomEvent<unknown>).detail;
      if (!isWallpaperAccent(next)) return;
      cachedWallpaperAccent = next;
      if (lastSettings?.accent === 'wallpaper') applyAppearance(lastSettings, lastActive);
    });
  }
}

export function setWallpaperAccentCache(colors: WallpaperAccent | null): void {
  cachedWallpaperAccent = colors;
}

/** 同一组颜色变量穿透各页 Shadow DOM；通知 / 错误仍使用语义色。 */
export function applyAppearance(s: Settings, active = s.enabled): void {
  ensureAccentSync();
  lastSettings = s;
  lastActive = active;
  const de = document.documentElement;
  if (active) {
    if (de.dataset.marginGlass !== s.glass) de.dataset.marginGlass = s.glass;
    if (de.dataset.marginGlassPreset !== s.glassPreset) de.dataset.marginGlassPreset = s.glassPreset;
  } else {
    de.removeAttribute('data-margin-glass');
    de.removeAttribute('data-margin-glass-preset');
  }
  const colors = !active || s.accent === 'classic'
    ? null
    : s.accent === 'blue'
      ? ['#007da8', '#006a91', '#60c7ed']
      : s.accent === 'pink'
        ? ['#b92f64', '#a82858', '#ff98be']
        : cachedWallpaperAccent;
  const primaryFg = colors ? (s.accent === 'wallpaper' ? pickAccentForeground(colors[0]) : '#fff') : null;
  const variables: [string, string | null | undefined][] = [
    ['--margin-primary', colors?.[0]], ['--margin-primary-fg', primaryFg],
    ['--margin-accent-light', colors?.[1]], ['--margin-accent-dark', colors?.[2]],
    ['--margin-btn-classic-a', active && s.accent === 'classic' ? '96%' : null],
  ];
  for (const [key, value] of variables) {
    if (value) { if (de.style.getPropertyValue(key) !== value) de.style.setProperty(key, value); }
    else de.style.removeProperty(key);
  }
}
