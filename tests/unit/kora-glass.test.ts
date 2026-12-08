import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { GLASS_PRESETS, compactPrismBend, glassPresetOf, koraChromaticScales, koraSpring, smin, snellBend } from '../../src/shared/glass';
import { DEFAULTS, sanitizeSettings } from '../../src/shared/settings';
import { koraLensData } from '../../src/content/ui/material-maps';

describe('Kora Liquid Glass optical formulas and presets', () => {
  it('matches the trigonometric Snell reference through the grazing-angle clamp', () => {
    let maxError = 0;
    for (let i = 0; i <= 16384; i++) {
      const x = i / 16384, u = 1 - x;
      const angle = Math.atan(Math.min(u ** 3 / Math.max(1e-4, 1 - u ** 4) ** .75, 7.5));
      const reference = Math.sin(angle - Math.asin(Math.sin(angle) / 1.5));
      maxError = Math.max(maxError, Math.abs(snellBend(x) - reference));
    }
    expect(maxError).toBeLessThan(1e-14);
  });

  // Pixel hashes from the original full SDF scan, before reusing constant spans.
  it.each([
    [1, 1, 0, 1, '79dfad351f79ef0e65a11fff0a9ed44bf628f9390ff06b92ee4ee5e2477616ea'],
    [33, 19, 8.5, 6.5, '95028344f651496298e500fcfcb4a3f87f480c01ec0cd2594874e5c5d45d65e5'],
    [19, 17, 100, 100, '960f19e67a8482f14293f8df291d4ff3b5fdaed9f7a721a3d991fabf7461ed1a'],
    [47, 78, 4, 21, '1fd3697a5a604cec563071359b76c13394706a626e29973a6496e1074b16ea46'],
    [256, 128, 18, 12, 'f80bc697194d51f78cd5001f5bd4189f3b81b337ae9cddfbe89f5fc82b29a59e'],
    [720, 400, 24, 18, 'ea72817b7d9d9b4a607e1bb7769a12d16ca71753eaf4c22081331384056ee201'],
  ] as const)('preserves all Kora RGBA bytes at %ix%i (r=%s, bevel=%s)', (w, h, r, bevel, hash) => {
    expect(createHash('sha256').update(koraLensData(w, h, r, bevel)).digest('hex')).toBe(hash);
  });

  it('computes Squircle-Dome Snell bend (n=1.5) with strict zero bend in flat interior', () => {
    expect(snellBend(1)).toBe(0);
    expect(snellBend(1.5)).toBe(0);
    const rim = snellBend(0);
    const mid = snellBend(0.5);
    const inner = snellBend(0.9);
    expect(rim).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(inner);
    expect(inner).toBeGreaterThan(0);
  });

  it('bakes Kora SDF displacement map with undistorted interior, transparent outside corners, and symmetric rim bend', () => {
    const w = 160, h = 44, r = 22, bevel = 10;
    const data = koraLensData(w, h, r, bevel);
    // Flat interior center must be exact neutral [128, 128, 128, 255]
    const center = (22 * w + 80) * 4;
    expect([...data.slice(center, center + 4)]).toEqual([128, 128, 128, 255]);
    // Outer top-left corner outside rounded radius must be transparent
    expect(data[3]).toBe(0);
    // Left and right rim along middle row bend symmetrically inward
    const leftR = data[(22 * w + 2) * 4];
    const rightR = data[(22 * w + (w - 3)) * 4];
    expect(leftR).toBeGreaterThan(128);
    expect(rightR).toBeLessThan(128);
    expect(Math.abs(leftR + rightR - 256)).toBeLessThanOrEqual(1);
  });

  it('produces R > G > B chromatic dispersion scales across all three Kora presets', () => {
    for (const id of ['clear', 'prism', 'frost'] as const) {
      const p = GLASS_PRESETS[id];
      const [r, g, b] = koraChromaticScales(p.refract, p.chrom, 44);
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b);
      expect(b).toBeGreaterThan(0);
    }
    expect(GLASS_PRESETS.prism.refract).toBeGreaterThan(GLASS_PRESETS.clear.refract);
    expect(GLASS_PRESETS.frost.frost).toBeGreaterThan(GLASS_PRESETS.clear.frost);
    expect(GLASS_PRESETS.prism.panelBlur).toBeLessThan(GLASS_PRESETS.clear.panelBlur);
    expect(GLASS_PRESETS.clear.panelBlur).toBeLessThan(GLASS_PRESETS.frost.panelBlur);
    expect(glassPresetOf('invalid').id).toBe('clear');
  });

  it('concentrates prism dispersion in a narrow outer rim while keeping interior unobstructed', () => {
    expect(compactPrismBend(0)).toBe(1);
    expect(compactPrismBend(1)).toBe(0);
    expect(compactPrismBend(0.25)).toBeGreaterThan(compactPrismBend(0.5));
    expect(compactPrismBend(0.5)).toBeGreaterThan(compactPrismBend(0.75));
    const prismBevel = GLASS_PRESETS.prism.bevel;
    expect(prismBevel).toBeLessThanOrEqual(10);
    const data = koraLensData(160, 42, 21, prismBevel, true);
    // Exterior rim at y=2, x=80 (depth = 2.5px) retains high optical bend for vivid thin dispersion
    const outerRimG = data[(2 * 160 + 80) * 4 + 1];
    expect(outerRimG - 128).toBeGreaterThan(Math.round(127 * 0.65));
    // Central interior across rows y=9..32 remains strictly undistorted [128, 128, 128, 255]
    for (let y = 9; y <= 32; y++) {
      const idx = (y * 160 + 80) * 4;
      expect([...data.slice(idx, idx + 4)]).toEqual([128, 128, 128, 255]);
    }
  });

  it('implements smin fusion bridge and closed-form damped spring (z=0.53, wn=11.1)', () => {
    expect(smin(4, 4, 16)).toBeLessThan(4);
    expect(smin(4, 4, 0.2)).toBe(4);

    expect(koraSpring(0)).toBe(0);
    expect(koraSpring(1.25)).toBe(1);
    expect(koraSpring(2)).toBe(1);
    // Controlled overshoot near first peak (~0.33s)
    expect(koraSpring(0.33)).toBeGreaterThan(1.05);
    expect(koraSpring(0.33)).toBeLessThan(1.25);
  });

  it('sanitizes glassPreset in settings with clear default', () => {
    expect(DEFAULTS.glassPreset).toBe('clear');
    expect(sanitizeSettings({ glass: 'liquid', glassPreset: 'prism' })).toMatchObject({ glass: 'liquid', glassPreset: 'prism' });
    expect(sanitizeSettings({ glass: 'liquid', glassPreset: 'frost' })).toMatchObject({ glass: 'liquid', glassPreset: 'frost' });
    expect(sanitizeSettings({ glass: 'liquid', glassPreset: 'unknown' })?.glassPreset).toBe('clear');
  });
});
