/**
 * Dedicated importer for the Steam Workshop "Audio Visualizer" (Workshop 893418273): only when the author's original
 * index.html / main.js / font.css are verified by SHA-256 against the bundled hashes does it assemble a WallpaperWebPackage
 * from the extension-bundled, manually reviewed renderer assets; user-provided scripts are never executed, custom preset images under files/ get
 * path-traversal validation, total assets stay under 256MB, and files are read in 4MB chunks to cap memory peaks.
 */
import type { WallpaperWebPackage } from '../shared/wallpaper';
import type { WeProjectJson } from './we-scanner';

export const AUDIO_VISUALIZER_ID = '893418273';
export type ReadProjectFile = (relativePath: string) => Promise<File | null>;
type Assets = Map<string, File>;

const ORIGINAL = {
  'index.html': 'a7c4ea6c6932537e87c7563fd7a8b531a7c822d46ad600c6ccc2dc202f87ad3a',
  'main.js': 'fd5c791d2d95e7cee79288f30769993a41d2897ee1cee57329be766f233cce8f',
  'font/font.css': '5615542984b0021f351827d20a9a859ebd6b68852af5444bbdb1ab3f7749ca81',
};
const MIME: Record<string, string> = {
  webm: 'video/webm', woff: 'font/woff', woff2: 'font/woff2',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
};
const MAX_ASSET_BYTES = 256 * 1024 * 1024;

/** Check the original program before selecting the bundled, reviewed renderer.
 * Read only small code files; never execute or persist user-provided scripts. */
export async function inspectVisualizer(read: ReadProjectFile): Promise<Assets | null> {
  let css = '';
  for (const [path, expected] of Object.entries(ORIGINAL)) {
    const file = await read(path);
    if (!file?.size || file.size > 1024 * 1024) return null;
    const bytes = await file.arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== expected) return null;
    if (path.endsWith('.css')) css = new TextDecoder().decode(bytes);
  }
  const fonts = Array.from(css.matchAll(/url\(['"]([\w.-]+\.woff2?)['"]\)/gi), match => 'font/' + match[1]);
  const assets: Assets = new Map();
  for (const path of new Set(['1.webm', '2.webm', '3.webm', ...fonts])) {
    const file = await read(path);
    if (!file?.size) return null;
    assets.set(path, file);
  }
  return assets;
}

/** A preset may provide its own image in its files/ directory. Other local paths and
 * slideshow directories cannot be resolved from the selected Workshop project. */
export async function visualizerPresetAssets(
  defaults: Assets, definitions: NonNullable<NonNullable<WeProjectJson['general']>['properties']>,
  properties: Record<string, unknown>, read: ReadProjectFile,
): Promise<Assets | null> {
  const assets = new Map(defaults);
  for (const [key, definition] of Object.entries(definitions)) {
    if (definition.type !== 'file' && definition.type !== 'directory') continue;
    const value = properties[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || definition.type === 'directory') return null;
    const parts = value.split('/');
    if (parts[0] !== 'files' || parts.length < 2 || parts.some(p => !p || p === '.' || p === '..' || /[:\\\x00-\x1f]/.test(p)) ||
      !/\.(?:gif|webp|png|jpe?g|avif)$/i.test(value)) return null;
    const file = await read(value);
    if (!file?.size) return null;
    assets.set(value, file);
  }
  return assets;
}

export function visualizerPackage(assets: Assets) {
  const size = Array.from(assets.values()).reduce((sum, f) => sum + f.size, 0);
  if (!size || size > MAX_ASSET_BYTES) return null;
  return {
    size,
    async loadWebPackage(signal?: AbortSignal): Promise<WallpaperWebPackage> {
      const files: Record<string, Blob> = {};
      for (const [path, file] of assets) {
        const parts: Blob[] = [];
        const chunkBytes = 4 * 1024 * 1024;
        for (let start = 0; start < file.size; start += chunkBytes) {
          signal?.throwIfAborted();
          parts.push(new Blob([await file.slice(start, start + chunkBytes).arrayBuffer()]));
        }
        files[path] = new Blob(parts, { type: MIME[path.split('.').pop()!.toLowerCase()] });
      }
      signal?.throwIfAborted();
      return { entry: 'index.html', files };
    },
  };
}
