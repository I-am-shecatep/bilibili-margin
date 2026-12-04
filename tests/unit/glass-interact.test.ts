import { afterEach, expect, it, vi } from 'vitest';
import { attachGlassInteraction } from '../../src/content/ui/glass-interact';

vi.mock('../../src/content/motion', () => ({ uiReducedMotion: () => false }));
afterEach(() => vi.unstubAllGlobals());

function fakeSpan() {
  const children: ReturnType<typeof fakeSpan>[] = [];
  const node = {
    className: '',
    isConnected: true,
    style: { transform: '', opacity: '', left: '', top: '', setProperty: vi.fn() },
    setAttribute: vi.fn(),
    addEventListener: vi.fn(),
    append(...items: ReturnType<typeof fakeSpan>[]) { children.push(...items); },
    remove() { node.isConnected = false; },
    get childElementCount() { return children.length; },
    get firstElementChild() { return children[0] ?? null; },
    get nextElementSibling() { return null; },
    children,
  };
  return node;
}

it('moves compositor glow child via transform once per frame without mutating host CSS variables', () => {
  const dataset = { marginGlass: 'liquid' };
  const created: ReturnType<typeof fakeSpan>[] = [];
  vi.stubGlobal('document', {
    documentElement: { dataset },
    createElement: vi.fn(() => { const n = fakeSpan(); created.push(n); return n; }),
  });
  vi.stubGlobal('window', new EventTarget());
  let frame!: FrameRequestCallback;
  const schedule = vi.fn((fn: FrameRequestCallback) => { frame = fn; return 1; });
  vi.stubGlobal('requestAnimationFrame', schedule);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const rect = vi.fn(() => ({ left: 10, top: 20, width: 200, height: 44 }));
  const hostStyle = { setProperty: vi.fn(), removeProperty: vi.fn() };
  const el = Object.assign(new EventTarget(), {
    style: hostStyle,
    closest: () => null,
    getRootNode: () => document,
    getBoundingClientRect: rect,
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    append: vi.fn(),
  });
  const dispose = attachGlassInteraction(el as unknown as HTMLElement, { ripple: false });
  const move = (x: number) => el.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: x, clientY: 83, pointerType: 'mouse' }));
  for (let x = 0; x < 100; x++) move(x);
  expect(schedule).toHaveBeenCalledOnce();
  expect(rect).not.toHaveBeenCalled();
  frame(10);
  expect(rect).toHaveBeenCalledOnce();
  // Host style is never touched on pointermove (avoids subtree style recalc & backdrop-filter invalidation)
  expect(hostStyle.setProperty).not.toHaveBeenCalled();
  const glow = created.find((n) => n.className.includes('lg-glow'))!;
  expect(glow).toBeTruthy();
  expect(glow.style.transform).toBe('translate3d(-21.0px, -47.0px, 0)');
  expect(glow.style.opacity).toBe('1');
  move(100);
  el.dispatchEvent(new Event('pointerleave'));
  expect(cancelAnimationFrame).toHaveBeenCalledOnce();
  expect(glow.style.opacity).toBe('0');
  dataset.marginGlass = 'flat';
  move(101);
  expect(schedule).toHaveBeenCalledTimes(2);
  dataset.marginGlass = 'soft';
  move(102);
  dispose();
  move(103);
  expect(schedule).toHaveBeenCalledTimes(3);
  expect(cancelAnimationFrame).toHaveBeenCalledTimes(2);
  expect(rect).toHaveBeenCalledOnce();
});

it('caches hover geometry and refreshes it after scrolling, resizing, or pointer cancellation', () => {
  const doc = { documentElement: { dataset: { marginGlass: 'liquid' } }, createElement: fakeSpan };
  const viewport = new EventTarget();
  const listen = vi.spyOn(viewport, 'addEventListener');
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', viewport);
  let frame!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1; });
  const root = new EventTarget();
  let left = 10;
  const rect = vi.fn(() => ({ left, top: 20, width: 200, height: 44 }));
  const el = Object.assign(new EventTarget(), {
    closest: () => null,
    getRootNode: () => root,
    getBoundingClientRect: rect,
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    append: vi.fn(),
  });
  const dispose = attachGlassInteraction(el as unknown as HTMLElement);
  const pointer = (type: string) => el.dispatchEvent(Object.assign(new Event(type), {
    button: 0, clientX: 100, clientY: 50, pointerType: 'mouse',
  }));
  const move = () => { pointer('pointermove'); frame(0); };

  expect(listen).not.toHaveBeenCalled();
  pointer('pointerenter');
  expect(listen).toHaveBeenCalledWith('resize', expect.any(Function), expect.objectContaining({ passive: true }));
  expect(listen).toHaveBeenCalledWith('scroll', expect.any(Function), expect.objectContaining({ capture: true, passive: true }));
  move();
  move();
  pointer('pointerdown');
  expect(rect).toHaveBeenCalledOnce();
  const host = el.append.mock.calls[0][0];
  expect(host.children.at(-1).style.left).toBe('90.0px');

  left = 30;
  root.dispatchEvent(new Event('scroll'));
  pointer('pointerdown');
  expect(host.children.at(-1).style.left).toBe('70.0px');
  move();
  expect(rect).toHaveBeenCalledTimes(2);
  viewport.dispatchEvent(new Event('resize'));
  move();
  expect(rect).toHaveBeenCalledTimes(3);
  viewport.dispatchEvent(new Event('scroll'));
  move();
  expect(rect).toHaveBeenCalledTimes(4);

  const hoverSignal = (listen.mock.calls[0][2] as AddEventListenerOptions).signal;
  pointer('pointercancel');
  expect(hoverSignal?.aborted).toBe(true);
  move();
  expect(rect).toHaveBeenCalledTimes(5);
  const nextHoverSignal = (listen.mock.calls[2][2] as AddEventListenerOptions).signal;
  dispose();
  expect(nextHoverSignal?.aborted).toBe(true);
});
