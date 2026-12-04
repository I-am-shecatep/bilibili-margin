import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULTS, type Settings } from '../../src/shared/settings';
import * as settings from '../../src/shared/settings';
import * as tags from '../../src/content/tags';
import { startNativeFilter } from '../../src/content/native-filter';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('watches only with active filters, marks the outer card and ignores late tags after disposal', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('location', { href: 'https://search.bilibili.com/all' });
  const events = new EventTarget();
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
  vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events));
  const observe = vi.fn(), disconnect = vi.fn();
  vi.stubGlobal('MutationObserver', class { observe = observe; disconnect = disconnect; });
  let changed!: (next: Settings, prev: Settings) => void;
  const unsubscribe = vi.fn();
  vi.spyOn(settings, 'onSettingsChange').mockImplementation(fn => { changed = fn; return unsubscribe; });
  let complete!: (tags: string[]) => void;
  vi.spyOn(tags, 'ensureTags').mockReturnValue(new Promise(resolve => { complete = resolve; }));
  class Card {
    mark: string | null = null;
    constructor(readonly parentElement: Card | null = null) {}
    closest() { return null; }
    getAttribute() { return this.mark; }
    setAttribute(_key: string, value: string) { this.mark = value; }
    removeAttribute() { this.mark = null; }
    querySelector(s: string) {
      if (s.includes('/video/')) return { href: 'https://www.bilibili.com/video/BV123' };
      return s.includes('h3') ? { textContent: 'hide me' } : null;
    }
  }
  const outer = new Card(), inner = new Card(outer);
  const items = vi.fn(() => [outer, inner]);
  const root = { parentElement: null, querySelectorAll: items };
  const doc = Object.assign(new EventTarget(), { documentElement: {}, querySelectorAll: vi.fn(() => [root]) });
  vi.stubGlobal('document', doc);
  startNativeFilter('search', DEFAULTS);
  expect(observe).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);

  const enabled = { ...DEFAULTS, filters: { ...DEFAULTS.filters, keywords: ['hide me'] } };
  changed(enabled, DEFAULTS);
  await vi.advanceTimersByTimeAsync(140);
  expect(observe).toHaveBeenCalledOnce();
  expect(outer.mark).toBe('native');
  expect(inner.mark).toBeNull();
  changed({ ...enabled, theme: 'dark' }, enabled);
  await vi.advanceTimersByTimeAsync(140);
  expect(items).toHaveBeenCalledOnce();
  changed(DEFAULTS, enabled);
  expect(outer.mark).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  changed(enabled, DEFAULTS);
  await vi.advanceTimersByTimeAsync(140);
  expect(outer.mark).toBe('native');
  doc.dispatchEvent(new Event('margin:page-dispose'));
  expect(unsubscribe).toHaveBeenCalledOnce();
  complete([]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(outer.mark).toBeNull();
  expect(items).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
