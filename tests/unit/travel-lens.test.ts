import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/content/motion', () => ({ uiReducedMotion: () => false }));

import {
  attachTravelLens,
  computeLensPadding,
  LENS_EXPAND,
  LENS_SPRINGS,
  stepLensSpring,
} from '../../src/content/ui/travel-lens';

describe('travel-lens physics & geometry', () => {
  it('locks GlassLens spring and expansion constants', () => {
    expect(LENS_SPRINGS.slide).toEqual({ omega: 14, zeta: 0.75 });
    expect(LENS_SPRINGS.drag).toEqual({ omega: 40, zeta: 0.999 });
    expect(LENS_SPRINGS.press).toEqual({ omega: 16, zeta: 0.60 });
    expect(LENS_EXPAND).toEqual({ width: 0.12, height: 0.35, landingRatio: 0.06 });
  });

  it('steps damped spring identically across 60Hz, 120Hz, and 240Hz frame rates', () => {
    const simulate = (hz: number, seconds: number, omega: number, zeta: number) => {
      let x = 0;
      let v = 0;
      const steps = Math.round(hz * seconds);
      const dt = 1 / hz;
      for (let i = 0; i < steps; i++) {
        [x, v] = stepLensSpring(x, v, 200, dt, omega, zeta);
      }
      return { x, v };
    };

    const s60 = simulate(60, 0.25, LENS_SPRINGS.slide.omega, LENS_SPRINGS.slide.zeta);
    const s120 = simulate(120, 0.25, LENS_SPRINGS.slide.omega, LENS_SPRINGS.slide.zeta);
    const s240 = simulate(240, 0.25, LENS_SPRINGS.slide.omega, LENS_SPRINGS.slide.zeta);

    expect(Math.abs(s60.x - s120.x)).toBeLessThan(1e-6);
    expect(Math.abs(s120.x - s240.x)).toBeLessThan(1e-6);
    expect(Math.abs(s60.v - s240.v)).toBeLessThan(1e-5);

    // Slide spring overshoots slightly (zeta = 0.75) and settles within ~0.85s below settle threshold (< 0.25px, < 0.8px/s)
    const settled = simulate(60, 0.85, LENS_SPRINGS.slide.omega, LENS_SPRINGS.slide.zeta);
    expect(Math.abs(settled.x - 200)).toBeLessThan(0.25);
    expect(Math.abs(settled.v)).toBeLessThan(0.8);

    // Drag spring tracks tightly without bounce (zeta = 0.999)
    const dragFast = simulate(120, 0.12, LENS_SPRINGS.drag.omega, LENS_SPRINGS.drag.zeta);
    expect(dragFast.x).toBeGreaterThan(188);
    expect(dragFast.x).toBeLessThanOrEqual(200.1);
  });

  it('computes safe canvas overhang padding for non-scrollable and scrollable tracks', () => {
    const normal = computeLensPadding(44, false);
    expect(normal).toEqual({ padX: 16, padTop: 19, padBottom: 56 });

    const scrollable = computeLensPadding(44, true);
    expect(scrollable).toEqual({ padX: 0, padTop: 19, padBottom: 56 });
  });

  it('degrades cleanly to a no-op handle outside browser DOMs', () => {
    const handle = attachTravelLens({
      host: {} as HTMLElement,
      getItems: () => [],
    });
    expect(handle.canRun()).toBe(false);
    expect(handle.isActive()).toBe(false);
    expect(handle.travelTo({ x: 40, y: 4, w: 60, h: 32 })).toBe(false);
    expect(handle.beginHold({ x: 0, y: 4, w: 60, h: 32 })).toBe(false);
    expect(() => {
      handle.anchor({ x: 0, y: 4, w: 60, h: 32 });
      handle.dragTo(50, 60);
      handle.endHold({ x: 40, y: 4, w: 60, h: 32 });
      handle.markDirty();
      handle.cancel();
      handle.dispose();
    }).not.toThrow();
  });
});
