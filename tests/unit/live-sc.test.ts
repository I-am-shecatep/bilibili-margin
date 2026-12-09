import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SC_UPDATE, type LiveSc } from '../../src/content/live-sc-protocol';
import { receiveLiveSc, retainChanges } from '../../src/content/pages/live-sc-receiver';
import {
  applyChanges, emptyArchive, keyForRoom, plausibleStart, storeLiveSc,
  type Archive, type Change, type Scope,
} from '../../src/shared/live-sc-archive';

const encoder = new TextEncoder();
const entryBytes = (key: string, value: unknown) => encoder.encode(key + JSON.stringify(value)).length;

function createStorageMock(quota = 10 * 1024 * 1024, withBytesInUse = true) {
  const data: Record<string, unknown> = {};
  const local: Record<string, unknown> = {
    QUOTA_BYTES: quota,
    get: vi.fn(async (keys: string | string[] | null) => {
      if (keys === null) return { ...data };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter(k => k in data).map(k => [k, data[k]]));
    }),
    set: vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(data, patch);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete data[k];
    }),
  };
  if (withBytesInUse) {
    local.getBytesInUse = vi.fn(async (keys: string | string[] | null) => {
      if (keys === null) return Object.entries(data).reduce((s, [k, v]) => s + entryBytes(k, v), 0);
      const list = Array.isArray(keys) ? keys : [keys];
      return list.reduce((s, k) => s + (k in data ? entryBytes(k, data[k]) : 0), 0);
    });
  }
  vi.stubGlobal('chrome', { storage: { local } });
  return { data, local };
}

function makeSc(id: string, sentAt: number, message = '测试 SC'): LiveSc {
  return { id, sentAt, nickname: '观众', amount: 30, duration: 5, message };
}

function stubLiveWindow(initialPath: string) {
  const target = new EventTarget();
  const loc = { hostname: 'live.bilibili.com', pathname: initialPath, search: '' };
  const fakeWindow = Object.assign(target, { top: target, location: loc });
  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('top', fakeWindow);
  vi.stubGlobal('location', loc);
  if (typeof globalThis.CustomEvent === 'undefined') {
    vi.stubGlobal('CustomEvent', class extends Event {
      detail: unknown;
      constructor(type: string, init?: CustomEventInit) {
        super(type);
        this.detail = init?.detail;
      }
    });
  }
  return {
    loc,
    emitPageEvent(payload: unknown) {
      fakeWindow.dispatchEvent(new CustomEvent(SC_UPDATE, { detail: JSON.stringify(payload) }));
    },
    navigate(nextPath: string) {
      loc.pathname = nextPath;
      fakeWindow.dispatchEvent(new Event('popstate'));
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('P1: live SC room/session isolation and untrusted input defense', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);

  beforeEach(() => { createStorageMock(); });

  it('rejects implausible future or ancient broadcast start times', () => {
    const now = nowSec();
    expect(plausibleStart(now - 3600)).toBe(true);
    expect(plausibleStart(now + 30)).toBe(true);
    expect(plausibleStart(now + 31)).toBe(false);
    expect(plausibleStart(now + 86400)).toBe(false);
    expect(plausibleStart(1230767999)).toBe(false);
    expect(plausibleStart(0)).toBe(false);
    expect(plausibleStart('1700000000')).toBe(false);
  });

  it('rejects storeLiveSc writes from subframes, mismatched paths, future starts, or cross-room payloads', async () => {
    const start = nowSec() - 1000;
    const scope: Scope = { room: '902', start, path: '/903' };
    const msg: Change = { type: 'messages', room: '902', start, items: [makeSc('1', start + 10)] };
    const sender = { frameId: 0, url: 'https://live.bilibili.com/903' };

    await expect(storeLiveSc({ margin: 'live-sc-archive', scope, changes: [msg] }, { ...sender, frameId: 1 }))
      .rejects.toThrow(/Invalid SC archive scope/);
    await expect(storeLiveSc({ margin: 'live-sc-archive', scope, changes: [msg] }, { frameId: 0, url: 'https://live.bilibili.com/901' }))
      .rejects.toThrow(/Invalid SC archive scope/);
    await expect(storeLiveSc({ margin: 'live-sc-archive', scope, changes: [msg] }, { frameId: 0, url: 'https://www.bilibili.com/903' }))
      .rejects.toThrow(/Invalid SC archive scope/);
    await expect(storeLiveSc({ margin: 'live-sc-archive', scope: { ...scope, start: nowSec() + 600 }, changes: [msg] }, sender))
      .rejects.toThrow(/Invalid SC archive scope/);
    await expect(storeLiveSc({
      margin: 'live-sc-archive', scope,
      changes: [{ type: 'messages', room: '999', start, items: [makeSc('1', start + 10)] }],
    }, sender)).rejects.toThrow(/Invalid SC archive scope/);
    await expect(storeLiveSc({
      margin: 'live-sc-archive', scope,
      changes: [{ type: 'delete', room: '902', start: start + 60, ids: ['1'] }],
    }, sender)).rejects.toThrow(/Invalid SC archive scope/);

    const saved = await storeLiveSc({ margin: 'live-sc-archive', scope, changes: [msg] }, sender);
    expect(saved?.confirmed).toBe(true);
    expect(saved?.items.map(i => i.id)).toEqual(['1']);
  });

  it('overwrites unconfirmed legacy poisoned future start, but protects confirmed newer sessions', async () => {
    const { data } = createStorageMock();
    const now = nowSec();
    const realStart = now - 3600;
    const sender = { frameId: 0, url: 'https://live.bilibili.com/901' };

    // Legacy unconfirmed archive with a forged future start within skew window
    data[keyForRoom('901')] = { start: now + 20, items: [makeSc('90', now)], deleted: [] };
    const replaced = await storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start: realStart, path: '/901' },
      changes: [{ type: 'messages', room: '901', start: realStart, items: [makeSc('1', now - 10)] }],
    }, sender);
    expect(replaced?.start).toBe(realStart);
    expect(replaced?.confirmed).toBe(true);
    expect(replaced?.items.map(i => i.id)).toEqual(['1']);

    // Older session write must NOT overwrite a newer confirmed session
    const ignored = await storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start: realStart - 7200, path: '/901' },
      changes: [{ type: 'messages', room: '901', start: realStart - 7200, items: [makeSc('2', realStart - 7100)] }],
    }, sender);
    expect(ignored).toBeUndefined();
    expect((data[keyForRoom('901')] as Archive).start).toBe(realStart);
  });

  it('binds short room ID via room_init and drops forged cross-room or wrong-session page events', async () => {
    const start = nowSec() - 1800;
    const env = stubLiveWindow('/903');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      expect(url).toBe('https://api.live.bilibili.com/room/v1/Room/room_init?id=903');
      return new Response(JSON.stringify({
        code: 0, data: { room_id: 902, short_id: 903, live_status: 1, live_time: start },
      }), { status: 200 });
    }));

    const scopes: Array<Scope | undefined> = [];
    const accepted: Change[] = [];
    receiveLiveSc(s => scopes.push(s), c => accepted.push(c));

    env.emitPageEvent({ type: 'room', room: '902', start, live: true });
    await vi.waitFor(() => expect(scopes.at(-1)).toEqual({ path: '/903', room: '902', start }));

    // Forged cross-room messages, cross-room deletes, and future-session events
    env.emitPageEvent({ type: 'room', room: '999', start, live: true });
    env.emitPageEvent({ type: 'messages', room: '999', start, items: [makeSc('11', start + 5)] });
    env.emitPageEvent({ type: 'delete', room: '901', start, ids: ['99'] });
    env.emitPageEvent({ type: 'messages', room: '902', start: start + 60, items: [makeSc('12', start + 65)] });
    env.emitPageEvent({ type: 'messages', room: '902', start: nowSec() + 600, items: [makeSc('13', start + 10)] });

    // Legitimate event for verified room 902 and verified start
    env.emitPageEvent({ type: 'messages', room: '902', start, items: [makeSc('14', start + 20)] });

    expect(accepted).toHaveLength(1);
    expect(accepted[0].type === 'messages' && accepted[0].items.map(i => i.id)).toEqual(['14']);
  });
});

describe('P2: early SC buffering while liveTime is not yet ready', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);

  it('buffers SC arriving while start=0 and flushes both early and post-confirmation messages', async () => {
    const start = nowSec() - 600;
    const env = stubLiveWindow('/901');
    let resolveFetch!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { resolveFetch = resolve; })));

    const scopes: Array<Scope | undefined> = [];
    const accepted: Change[] = [];
    receiveLiveSc(s => scopes.push(s), c => accepted.push(c));

    // Room reports LIVE with liveTime not yet ready (start=0), then first SC arrives
    env.emitPageEvent({ type: 'room', room: '901', start: 0, live: true });
    env.emitPageEvent({
      type: 'messages', room: '901', start: 0,
      items: [makeSc('1', start + 5, '首条 SC'), makeSc('0', start - 100, '开播前旧条')],
    });
    // Forged event for another room while unconfirmed must also be filtered out on flush
    env.emitPageEvent({ type: 'messages', room: '999', start: 0, items: [makeSc('9', start + 5, '错房')] });

    expect(accepted).toHaveLength(0);

    resolveFetch(new Response(JSON.stringify({
      code: 0, data: { room_id: 901, short_id: 0, live_status: 1, live_time: start },
    }), { status: 200 }));

    await vi.waitFor(() => expect(scopes.at(-1)).toEqual({ path: '/901', room: '901', start }));
    // Second SC arrives after start is confirmed
    env.emitPageEvent({ type: 'messages', room: '901', start, items: [makeSc('2', start + 10, '第二条 SC')] });

    const archive = applyChanges(emptyArchive(start), accepted);
    expect(archive.items.map(i => i.id)).toEqual(['2', '1']);
  });

  it('discards stale pending buffer when switching rooms before confirmation', async () => {
    const start = nowSec() - 600;
    const env = stubLiveWindow('/901');
    let pendingResolve!: (response: Response) => void;
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('id=901')) return new Promise<Response>(resolve => { pendingResolve = resolve; });
      return Promise.resolve(new Response(JSON.stringify({
        code: 0, data: { room_id: 902, short_id: 0, live_status: 1, live_time: start },
      }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const scopes: Array<Scope | undefined> = [];
    const accepted: Change[] = [];
    receiveLiveSc(s => scopes.push(s), c => accepted.push(c));

    env.emitPageEvent({ type: 'messages', room: '901', start: 0, items: [makeSc('1', start + 5, '旧房未确认缓冲')] });
    env.navigate('/902');
    // Late response for 901 resolves after navigation
    pendingResolve(new Response(JSON.stringify({
      code: 0, data: { room_id: 901, short_id: 0, live_status: 1, live_time: start },
    }), { status: 200 }));

    env.emitPageEvent({ type: 'room', room: '902', start, live: true });
    await vi.waitFor(() => expect(scopes.at(-1)).toEqual({ path: '/902', room: '902', start }));
    expect(accepted).toHaveLength(0);
  });

  it('caps buffered changes to 200 messages and 1000 deletes', () => {
    const start = nowSec() - 100;
    const changes: Change[] = [
      { type: 'messages', room: '901', start: 0, items: Array.from({ length: 260 }, (_, i) => makeSc(String(i + 1), start + i)) },
      { type: 'delete', room: '901', start: 0, ids: Array.from({ length: 1200 }, (_, i) => String(i + 1)) },
    ];
    const retained = retainChanges(changes);
    const msgs = retained.find(c => c.type === 'messages');
    const dels = retained.find(c => c.type === 'delete');
    expect(msgs?.type === 'messages' ? msgs.items : []).toHaveLength(200);
    expect(dels?.type === 'delete' ? dels.ids : []).toHaveLength(1000);
  });
});

describe('P2: shared storage budget, LRU eviction, reserved quota, and Firefox fallback', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);

  it('evicts oldest touched rooms under the 1 MiB SC budget and preserves settings', async () => {
    const { data } = createStorageMock();
    const now = nowSec();
    const start = now - 3600;
    data['margin:settings'] = { theme: 'dark' };

    // Seed three legacy rooms totaling > 1 MiB
    for (let n = 0; n < 3; n++) {
      const s = start - 5000 + n * 100;
      data[keyForRoom(String(800 + n))] = {
        start: s, deleted: [],
        items: Array.from({ length: 200 }, (_, i) => makeSc(String(i + 1), s + i, 'x'.repeat(1950))),
      };
    }

    await storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start, path: '/901' },
      changes: [{ type: 'messages', room: '901', start, items: [makeSc('1', now - 5)] }],
    }, { frameId: 0, url: 'https://live.bilibili.com/901' });

    expect(data[keyForRoom('800')]).toBeUndefined();
    expect(data[keyForRoom('901')]).toBeDefined();
    expect(data['margin:settings']).toEqual({ theme: 'dark' });
    const scBytes = Object.entries(data)
      .filter(([k]) => k.startsWith('margin:live-sc:'))
      .reduce((sum, [k, v]) => sum + entryBytes(k, v), 0);
    expect(scBytes).toBeLessThanOrEqual(1024 * 1024);
  });

  it('reserves 256 KiB for extension settings, rejects writes when full, and still allows deletes', async () => {
    const quota = 512 * 1024;
    const { data } = createStorageMock(quota);
    const now = nowSec();
    const start = now - 600;
    const sender = { frameId: 0, url: 'https://live.bilibili.com/901' };

    await storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start, path: '/901' },
      changes: [{ type: 'messages', room: '901', start, items: [makeSc('1', now - 10, '已有留言')] }],
    }, sender);

    // Fill unrelated storage so remaining headroom is below RESERVED_BYTES (256 KiB)
    data['unrelated:blob'] = 'y'.repeat(quota - 200 * 1024);
    await expect(storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start, path: '/901' },
      changes: [{ type: 'messages', room: '901', start, items: [makeSc('2', now - 5, '配额已满')] }],
    }, sender)).rejects.toThrow(/SC archive storage budget exceeded/);

    // Explicit deletion under quota pressure should still succeed
    const afterDelete = await storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start, path: '/901' },
      changes: [{ type: 'delete', room: '901', start, ids: ['1'] }],
    }, sender);
    expect(afterDelete?.items).toHaveLength(0);
    expect(afterDelete?.deleted).toContain('1');
  });

  it('works cleanly when storage.local.getBytesInUse is unavailable (Firefox 140-143)', async () => {
    const { data } = createStorageMock(10 * 1024 * 1024, false);
    const now = nowSec();
    const start = now - 600;
    const saved = await storeLiveSc({
      margin: 'live-sc-archive',
      scope: { room: '901', start, path: '/901' },
      changes: [{ type: 'messages', room: '901', start, items: [makeSc('1', now - 5, 'Firefox ESR')] }],
    }, { frameId: 0, url: 'https://live.bilibili.com/901' });

    expect(saved?.items.map(i => i.message)).toEqual(['Firefox ESR']);
    expect(data[keyForRoom('901')]).toBeDefined();
  });
});
