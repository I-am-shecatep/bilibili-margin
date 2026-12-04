import { afterEach, expect, it, vi } from 'vitest';
import { attachGlass } from '../../src/content/ui/liquid-glass';
import { acquireGlassMap, releaseGlassMap } from '../../src/content/ui/glass-map-cache';

vi.mock('../../src/content/ui/glass-map-cache', () => ({ acquireGlassMap: vi.fn(), releaseGlassMap: vi.fn() }));
vi.mock('../../src/content/ui/glass-interact', () => ({ attachGlassInteraction: vi.fn() }));
vi.mock('../../src/content/dom', () => ({ setMarkup: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('defers optics in soft mode and releases stale, mounted and post-dispose map requests once each', async () => {
  vi.useFakeTimers();
  const dataset = { marginGlass: 'soft', marginGlassPreset: 'clear' };
  const nodes = () => ({ setAttribute: vi.fn(), append: vi.fn(), remove: vi.fn(), cloneNode: nodes });
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset }, createElementNS: vi.fn(nodes) });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('CSS', { supports: () => true });
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('getComputedStyle', () => ({ borderTopLeftRadius: '12px' }));
  let sync!: () => void;
  vi.stubGlobal('MutationObserver', class {
    constructor(fn: () => void) { sync = fn; }
    observe() {} disconnect() {}
  });
  let resize!: (width: number) => void;
  const observe = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: ResizeObserverCallback) {
      resize = width => fn([{ borderBoxSize: [{ inlineSize: width, blockSize: 36 }] }] as ResizeObserverEntry[], this as unknown as ResizeObserver);
    }
    observe = observe; disconnect() {}
  });
  let finish!: (url: string) => void;
  vi.mocked(acquireGlassMap).mockImplementation(() => ({
    users: 1, ready: new Promise(resolve => { finish = resolve; }),
  }));
  const el = { style: { backdropFilter: '' }, dataset: {}, getAttribute: () => null, removeAttribute: vi.fn(), classList: { contains: () => false } };
  const filters = nodes();
  const dispose = attachGlass(el as unknown as HTMLElement, filters as unknown as SVGSVGElement, { profile: 'lens' });
  expect(observe).not.toHaveBeenCalled();
  expect(filters.append).not.toHaveBeenCalled();
  expect(el.style.backdropFilter).toContain('blur(10px)');
  dataset.marginGlass = 'liquid'; sync(); resize(100);
  dataset.marginGlass = 'flat'; sync();
  finish('blob:stale'); await Promise.resolve();
  expect(releaseGlassMap).toHaveBeenCalledTimes(1);
  expect(filters.append).not.toHaveBeenCalled();
  expect(el.style.backdropFilter).toBe('none');
  dataset.marginGlass = 'liquid'; sync(); resize(120);
  await vi.advanceTimersByTimeAsync(80);
  finish('blob:visible'); await Promise.resolve();
  expect(filters.append).toHaveBeenCalledOnce();
  expect(el.style.backdropFilter).toContain('blur(0.35px)');
  resize(160);
  await vi.advanceTimersByTimeAsync(80);
  doc.dispatchEvent(new Event('margin:page-dispose'));
  dispose();
  finish('blob:too-late'); await Promise.resolve();
  expect(releaseGlassMap).toHaveBeenCalledTimes(3);
  expect(new Set(vi.mocked(releaseGlassMap).mock.calls.map(([map]) => map)).size).toBe(3);
  expect(filters.append).toHaveBeenCalledOnce();
  expect(el.style.backdropFilter).toBe('');
});
