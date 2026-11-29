import { afterEach, describe, expect, it, vi } from 'vitest';
import manifest from '../../public/manifest.json';
import { parseVideoUrl, readModalMessage, readVideoPosition, videoUrl, VIDEO_ORIGIN } from '../../src/shared/video-modal';
import { findPrimaryVideo, ModalPlayback } from '../../src/content/modal-media';

const bvid = 'BV1mdxN68E7F';
const path = '/video/' + bvid + '/';
const nonce = '2a3a50ef-5794-4c54-a852-9d8d41fa4e20';
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('canonical modal navigation', () => {
  it('opens the requested part and second and builds a clean new-tab URL', () => {
    const state = parseVideoUrl(VIDEO_ORIGIN + path + '?margin_modal=1&p=02&t=45.98&spm_id_from=fixture#comments');
    expect(state).toEqual({ bvid, p: 2, t: 45, title: '' });
    expect(videoUrl(state!, true)).toBe(VIDEO_ORIGIN + path + '?margin_modal=1&p=2&t=45');
    expect(videoUrl(state!)).toBe(VIDEO_ORIGIN + path + '?p=2&t=45');
    expect(videoUrl(parseVideoUrl(path)!)).toBe(VIDEO_ORIGIN + path);
  });
  it.each([
    'http://www.bilibili.com' + path, 'https://www.bilibili.com.evil.test' + path,
    'https://search.bilibili.com' + path, 'https://www.bilibili.com:444' + path,
    'https://name@www.bilibili.com' + path, 'javascript:alert(1)', 'about:blank',
    '//evil.test' + path, '/video/BVshort', path + 'nested', '/other' + path,
  ])('refuses malformed or untrusted watch URLs (%s)', href => expect(parseVideoUrl(href)).toBeNull());
  it.each(['p=0&t=-4', 'p=1.5&t=1e3', 'p=2&p=3&t=4&t=8', 'p=Infinity&t=9007199254740992'])(
    'omits invalid/ambiguous part and timestamp parameters (%s)', params => {
      expect(videoUrl(parseVideoUrl(path + '?' + params)!)).toBe(VIDEO_ORIGIN + path);
    });
  it('validates structured positions again when consuming a frame report', () => {
    expect(readVideoPosition({ bvid: bvid.toLowerCase(), title: ' title ' })).toEqual({ bvid: 'BV1mdxn68e7f', p: 1, t: 0, title: 'title' });
    for (const state of [{ bvid: path }, { bvid, p: '2' }, { bvid, t: Infinity }, { bvid, t: 1.9 }, { bvid, title: {} }]) {
      expect(readVideoPosition(state)).toBeNull();
    }
    expect(() => videoUrl({ bvid: '../invalid', p: 1, t: 0, title: '' })).toThrow();
  });
});

describe('modal sender isolation', () => {
  const source = {} as Window;
  const search = 'https://search.bilibili.com';
  const data = { type: 'margin:modal-pause', nonce };
  const message = (origin = search, sender = source, payload = data) => ({ origin, source: sender, data: payload }) as MessageEvent;

  it('pins the window, exact allowlisted origin and active session together', () => {
    expect(readModalMessage(message(), source, search, nonce)).toBe(data);
    expect(readModalMessage(message(), {} as Window, search, nonce)).toBeNull();
    expect(readModalMessage(message(), null, search, nonce)).toBeNull();
    expect(readModalMessage(message(VIDEO_ORIGIN), source, search, nonce)).toBeNull();
    for (const origin of ['https://www.bilibili.com.evil.test', 'https://member.bilibili.com', 'http://search.bilibili.com', 'null']) {
      expect(readModalMessage(message(origin), source, origin, nonce)).toBeNull();
    }
    expect(readModalMessage(message(), source, search, crypto.randomUUID())).toBeNull();
  });
  it('requires hello and a UUID before accepting a session, including cross-origin parents', () => {
    expect(readModalMessage(message(), source, search)).toBeNull();
    for (const host of ['www', 'search', 'space', 't', 'message', 'live']) {
      const origin = 'https://' + host + '.bilibili.com';
      const hello = { type: 'margin:modal-hello', nonce };
      expect(readModalMessage(message(origin, source, hello), source, origin)).toBe(hello);
    }
    expect(readModalMessage(message(search, source, { type: 'margin:modal-hello', nonce: '' }), source, search)).toBeNull();
  });
  it('injects only the small watch entry in subframes', () => {
    const frames = manifest.content_scripts.filter(script => script.all_frames);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ js: ['modalFrame.js'], matches: [VIDEO_ORIGIN + '/video/*'], run_at: 'document_start' });
    expect(manifest.content_scripts.find(script => script.js.includes('content.js'))?.matches).toHaveLength(6);
  });
  it.each(['top', 'nested', 'other-path', 'missing-flag', 'untrusted-parent'])(
    'leaves %s documents untouched at startup', async kind => {
      const top = {};
      const win = kind === 'top' ? top : {};
      const addEventListener = vi.fn();
      vi.stubGlobal('window', Object.assign(win, { top, parent: kind === 'nested' ? {} : top, addEventListener }));
      vi.stubGlobal('location', new URL(VIDEO_ORIGIN + (kind === 'other-path' ? '/list/' : path) + (kind === 'missing-flag' ? '' : '?margin_modal=1')));
      vi.stubGlobal('document', { referrer: kind === 'untrusted-parent' ? 'https://evil.test/' : search + '/' });
      vi.resetModules();
      await import('../../src/content/modal-frame');
      expect(addEventListener).not.toHaveBeenCalled();
    });

  it('runs a cross-origin session with watch redesign off and releases its subscriptions on close', async () => {
    vi.useFakeTimers();
    const parent = { postMessage: vi.fn() };
    const win = Object.assign(new EventTarget(), { top: parent, parent, setInterval });
    vi.stubGlobal('window', win);
    vi.stubGlobal('location', new URL(VIDEO_ORIGIN + path + '?margin_modal=1&p=2'));
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
    const video = Object.assign(new EventTarget(), player(false), { currentTime: 12.5, readyState: 0, closest: () => null });
    const wrap = { querySelectorAll: () => [video] };
    const style = { remove: vi.fn() };
    const root = { classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() }, append: vi.fn(), dataset: {} };
    vi.stubGlobal('document', {
      documentElement: root, referrer: search + '/all', title: '测试视频', createElement: () => style,
      querySelector: (s: string) => s === '.video-title' ? null : wrap,
    });
    const unsubscribe = vi.fn();
    vi.stubGlobal('chrome', { storage: {
      onChanged: { addListener: vi.fn(), removeListener: unsubscribe },
      local: { get: vi.fn(async () => ({ 'margin:settings': { watch: false, theme: 'dark' } })) },
    } });
    vi.resetModules();
    await import('../../src/content/modal-frame');
    const send = (type: string, token = nonce) => win.dispatchEvent(Object.assign(new Event('message'), {
      data: { type: 'margin:modal-' + type, nonce: token }, source: parent, origin: search,
    }));
    send('request');
    expect(root.append).not.toHaveBeenCalled();
    expect(parent.postMessage).not.toHaveBeenCalled();
    send('hello');
    expect(parent.postMessage).not.toHaveBeenCalled();
    video.readyState = 2;
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(parent.postMessage).toHaveBeenCalledWith({
      type: 'margin:modal-ready', nonce, position: { bvid, p: 2, t: 12, title: '测试视频' },
    }, search);
    send('pause', crypto.randomUUID());
    expect(video.paused).toBe(false);
    send('pause');
    expect(video.paused).toBe(true);
    send('resume');
    expect(video.paused).toBe(false);
    video.currentTime = 32.5;
    video.dispatchEvent(new Event('seeked'));
    expect(parent.postMessage).toHaveBeenLastCalledWith({
      type: 'margin:modal-state', nonce, position: { bvid, p: 2, t: 32, title: '测试视频' },
    }, search);
    Object.assign(video, { error: { code: 4 } });
    video.dispatchEvent(new Event('error'));
    expect(parent.postMessage).toHaveBeenLastCalledWith({ type: 'margin:modal-failed', nonce }, search);
    Object.assign(video, { error: null });
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(parent.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'margin:modal-ready', nonce }), search);
    await vi.advanceTimersByTimeAsync(0);
    expect(root.dataset).toHaveProperty('marginTheme', 'dark');
    send('close');
    expect(video.paused).toBe(true);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(style.remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    parent.postMessage.mockClear();
    send('request');
    video.dispatchEvent(new Event('timeupdate'));
    expect(parent.postMessage).not.toHaveBeenCalled();
  });
});

function player(paused: boolean) {
  return {
    paused, ended: false, currentSrc: 'blob:fixture',
    pause: vi.fn(function (this: { paused: boolean }) { this.paused = true; }),
    play: vi.fn(async function (this: { paused: boolean }) { this.paused = false; }),
  };
}
describe('modal playback ownership', () => {
  it('finds a player in its open shadow root without selecting a sibling preview', () => {
    class Host {
      constructor(readonly shadowRoot: unknown) {}
      querySelectorAll() { return []; }
    }
    vi.stubGlobal('Element', Host);
    const primary = player(false), preview = player(false);
    const wrap = new Host({ querySelectorAll: () => [primary] });
    const doc = { querySelector: () => wrap, querySelectorAll: () => [preview] };
    expect(findPrimaryVideo(doc as unknown as Document)).toBe(primary);
  });
  it('does not walk every element of an unavailable player page', () => {
    vi.stubGlobal('Element', class {});
    const doc = { querySelector: () => null, querySelectorAll: vi.fn(() => []) };
    expect(findPrimaryVideo(doc as unknown as Document)).toBeNull();
    expect(doc.querySelectorAll).not.toHaveBeenCalledWith('*');
  });
  it('pauses once and restores only previously playing media', () => {
    const tracker = new ModalPlayback();
    const active = player(false);
    tracker.pause(active, bvid);
    tracker.pause(active, bvid);
    expect(active.pause).toHaveBeenCalledTimes(1);
    tracker.resume(active, bvid);
    tracker.resume(active, bvid);
    expect(active.play).toHaveBeenCalledTimes(1);
    const paused = player(true);
    tracker.pause(paused, bvid);
    paused.paused = false;
    tracker.keepPaused(paused);
    expect(paused.pause).toHaveBeenCalledTimes(1);
    tracker.resume(paused, bvid);
    expect(paused.play).not.toHaveBeenCalled();
  });
  it.each(['element', 'source', 'part'])('never starts a replacement %s on restore', kind => {
    const tracker = new ModalPlayback();
    const active = player(false);
    tracker.pause(active, bvid + '/1');
    const next = kind === 'element' ? player(true) : active;
    if (kind === 'source') next.currentSrc = 'blob:changed';
    tracker.resume(next, bvid + (kind === 'part' ? '/2' : '/1'));
    expect(next.play).not.toHaveBeenCalled();
  });
});
