// Live room SC event receiver (companion to live-sc.ts, not a standalone page bundle): parses SC_UPDATE events dispatched from the page world.
// Whether this stream is recorded is verified only by the isolated script via Bilibili public APIs; page events supply hints only and never make persistence decisions.
import { SC_UPDATE, scId, scMessage, type LiveSc, type ScUpdate } from '../live-sc-protocol';
import { isLive } from '../routes';
import { plausibleStart, type Change, type Scope } from '../../shared/live-sc-archive';

function parse(event: Event): ScUpdate | undefined {
  const detail = (event as CustomEvent<unknown>).detail;
  if (typeof detail !== 'string' || detail.length > 6_000_000) return;
  try {
    const value = JSON.parse(detail);
    const room = scId(value?.room);
    if (!room || (value.start !== 0 && !plausibleStart(value.start))) return;
    const { type, start } = value;
    if (type === 'room' && typeof value.live === 'boolean') return { type, room, start, live: value.live };
    if (type === 'messages' && Array.isArray(value.items)) {
      const items = value.items.slice(-500).map(scMessage).filter((item: LiveSc | undefined): item is LiveSc => !!item);
      if (items.length) return { type, room, start, items };
    }
    if (type === 'delete' && Array.isArray(value.ids)) {
      const ids = value.ids.slice(-1000).map(scId).filter(Boolean);
      if (ids.length) return { type, room, start, ids };
    }
  } catch { /* Ignore malformed page-world events. */ }
}

export function retainChanges(changes: readonly Change[]): Change[] {
  let messages = 200;
  let deletes = 1000;
  const recent: Change[] = [];
  for (let i = changes.length - 1; i >= 0 && (messages || deletes); i--) {
    const change = changes[i];
    if (change.type === 'messages' && messages) {
      const items = change.items.slice(-messages);
      messages -= items.length;
      recent.push({ ...change, items });
    }
    if (change.type === 'delete' && deletes) {
      const ids = change.ids.slice(-deletes);
      deletes -= ids.length;
      recent.push({ ...change, ids });
    }
  }
  return recent.reverse();
}

async function publicSession(path: string, signal: AbortSignal): Promise<Scope | undefined> {
  const addressRoom = scId(path.split('/')[1]);
  if (!addressRoom) return;
  const response = await fetch(`https://api.live.bilibili.com/room/v1/Room/room_init?id=${addressRoom}`, {
    credentials: 'omit', cache: 'no-store', signal,
  });
  if (!response.ok) return;
  const { code, data } = await response.json();
  const room = scId(data?.room_id);
  if (code !== 0 || !room || (room !== addressRoom && scId(data.short_id) !== addressRoom)
    || data.live_status !== 1 || !plausibleStart(data.live_time)) return;
  return { path, room, start: data.live_time };
}

export function receiveLiveSc(switchScope: (scope?: Scope) => void, accept: (change: Change) => void): void {
  let path = location.pathname;
  let scope: Scope | undefined;
  let pending: Change[] = [];
  let lookup: AbortController | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let lastLookup = 0;
  let observedStop = false;
  let waitingForNew = false;

  const matches = (change: Change, verified: Scope) => change.room === verified.room
    && (change.start === 0 || verified.start === change.start);
  const verify = async (currentPath: string) => {
    if (lookup || scheduled) return;
    const wait = 6000 - (Date.now() - lastLookup);
    if (wait > 0) {
      scheduled = setTimeout(() => { scheduled = undefined; void verify(currentPath); }, wait);
      return;
    }
    const controller = lookup = new AbortController();
    lastLookup = Date.now();
    try {
      for (const delay of [0, 1200, 4000]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        if (controller.signal.aborted || location.pathname !== currentPath) return;
        // The isolated script verifies the current URL against Bilibili. Page events supply
        // hints and visible content only, and never choose a persistent room or broadcast.
        const attempt = new AbortController();
        const abort = () => attempt.abort();
        controller.signal.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(abort, 4000);
        let confirmed: Scope | undefined;
        try { confirmed = await publicSession(currentPath, attempt.signal); }
        catch { /* Temporary network error. */ }
        finally {
          clearTimeout(timeout);
          controller.signal.removeEventListener('abort', abort);
        }
        if (controller.signal.aborted || location.pathname !== currentPath) return;
        if (!confirmed || (scope?.room === confirmed.room
          && (confirmed.start < scope.start || (waitingForNew && confirmed.start === scope.start)))) continue;
        if (scope?.room !== confirmed.room || scope.start !== confirmed.start) {
          scope = confirmed;
          switchScope(confirmed);
        }
        waitingForNew = observedStop = false;
        for (const change of pending) if (matches(change, confirmed)) accept(change);
        pending = [];
        return;
      }
    } finally {
      if (lookup === controller) lookup = undefined;
    }
  };

  const routeChanged = () => {
    if (path === location.pathname) return;
    path = location.pathname;
    lookup?.abort();
    lookup = undefined;
    clearTimeout(scheduled);
    scheduled = undefined;
    lastLookup = 0;
    observedStop = waitingForNew = false;
    pending = [];
    scope = undefined;
    switchScope();
  };
  window.addEventListener(SC_UPDATE, event => {
    routeChanged();
    if (!isLive()) return;
    const update = parse(event);
    if (!update) return;
    if (update.type === 'room') {
      if (!update.live) {
        if (scope?.room === update.room && scope.start === update.start) observedStop = true;
        return;
      }
      if (scope && scope.room !== update.room) return;
      if (scope && update.start === scope.start && !observedStop && !waitingForNew) return;
      if (scope && observedStop) waitingForNew = true;
      void verify(path);
      return;
    }
    if (scope && !waitingForNew && matches(update, scope)) {
      // After a confirmed stop, only explicit removal of an already scoped entry makes sense.
      if (!observedStop || update.type === 'delete') accept(update);
    } else if (!scope || update.room === scope.room) {
      pending = retainChanges([...pending, update]);
      void verify(path);
    }
  });
  const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('navigatesuccess', routeChanged);
  window.addEventListener('popstate', routeChanged);
  window.addEventListener('pageshow', event => {
    if (event.persisted && scope && isLive()) void verify(path);
  });
}
