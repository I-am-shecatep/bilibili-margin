/**
 * Ref-counted cache for glass displacement maps (capacity 24): keyed by size × radius × bevel × profile (kora/gradient/prism),
 * lazily baked to blob URLs for reuse, evicted LRU and revoked beyond capacity. A mounted feImage pins its own URL,
 * so in-use maps are never reclaimed early by a resize storm.
 */
import { koraGlassCanvas, materialCanvas } from './material-maps';

interface GlassMap {
  ready: Promise<string | null>;
  users: number;
}

// Keep recent shapes (including a previous radius/preset) warm. A mounted
// feImage pins its URL even when a resize storm exceeds the cache budget.
const maps = new Map<string, GlassMap>();
const capacity = 24;

function trim(): void {
  if (maps.size <= capacity) return;
  for (const [key, map] of maps) {
    if (map.users) continue;
    maps.delete(key);
    void map.ready.then(url => { if (url) URL.revokeObjectURL(url); });
    if (maps.size <= capacity) break;
  }
}

export function acquireGlassMap(w: number, h: number, radius: number, bezel: number, gradient: boolean, prism = false): GlassMap {
  const key = `${gradient ? 'gradient' : prism ? 'prism' : 'kora'}:${w}x${h}r${radius}b${bezel}`;
  const cached = maps.get(key);
  if (cached) {
    maps.delete(key);
    maps.set(key, cached);
    cached.users++;
    return cached;
  }
  const blob = new Promise<Blob | null>(resolve => {
    const canvas = gradient ? materialCanvas(w, h, radius, bezel, 'gradient') : koraGlassCanvas(w, h, radius, bezel, prism);
    canvas.toBlob(resolve);
  });
  const ready = blob.then(b => b && URL.createObjectURL(b)).catch(() => null);
  const map = { ready, users: 1 };
  maps.set(key, map);
  void ready.then(url => { if (!url && maps.get(key) === map) maps.delete(key); });
  trim();
  return map;
}

export function releaseGlassMap(map: GlassMap): void {
  map.users--;
  trim();
}
