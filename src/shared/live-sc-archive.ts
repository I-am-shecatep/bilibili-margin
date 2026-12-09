/**
 * Live SuperChat (SC) archive: validates the write scope, applies incremental changes (new messages/deletions), enforces capacity quotas and eviction, and reads/writes chrome.storage.local serially.
 * storeLiveSc runs only in the background service worker and additionally verifies the message originates from a live.bilibili.com top-level frame;
 * the content script side only uses archiveAt/applyChanges/keyForRoom for local reads and optimistic merging.
 */
import { scId, scMessage, type LiveSc, type ScUpdate } from '../content/live-sc-protocol';

export type Scope = { room: string; start: number; path: string };
export type Change = Exclude<ScUpdate, { type: 'room' }>;
export type ScArchiveWrite = { margin: 'live-sc-archive'; scope: Scope; changes: Change[] };
type Order = Pick<LiveSc, 'sentAt' | 'id'>;
export type Archive = { start: number; items: LiveSc[]; deleted: string[]; cutoff?: Order; confirmed?: true };
type RoomIndex = Record<string, { bytes: number; touched: number }>;

const LIMIT = 200;
const TOTAL_BYTES = 1024 * 1024;
const RESERVED_BYTES = 256 * 1024;
const MAX_ROOMS = 64;
const PREFIX = 'margin:live-sc:';
const INDEX = PREFIX + 'index-v2';
const encoder = new TextEncoder();
const bytes = (key: string, value: unknown) => encoder.encode(key + JSON.stringify(value)).length;
export const keyForRoom = (room: string) => PREFIX + room;
export const emptyArchive = (start: number): Archive => ({ start, items: [], deleted: [] });
const compare = (a: Order, b: Order) => b.sentAt - a.sentAt || b.id.length - a.id.length || b.id.localeCompare(a.id);
const now = () => Math.floor(Date.now() / 1000);
export const plausibleStart = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1230768000 && value <= now() + 30;

export function archiveAt(value: unknown, start: number): Archive {
  const archive = value as Archive | undefined;
  if (archive?.start !== start || !Array.isArray(archive.items) || !Array.isArray(archive.deleted)) return emptyArchive(start);
  const deleted = [...new Set(archive.deleted.map(scId).filter(Boolean))].slice(-1000);
  const tombstones = new Set(deleted);
  const rows = new Map<string, LiveSc>();
  for (const raw of archive.items.slice(0, LIMIT)) {
    const row = scMessage(raw);
    if (row && row.sentAt >= start && row.sentAt <= now() + 30 && !tombstones.has(row.id)) rows.set(row.id, row);
  }
  const cutoff = archive.cutoff;
  return {
    start, items: [...rows.values()].sort(compare), deleted,
    cutoff: cutoff && scId(cutoff.id) && plausibleStart(cutoff.sentAt) ? cutoff : undefined,
    confirmed: archive.confirmed === true ? true : undefined,
  };
}

export function applyChanges(archive: Archive, changes: readonly Change[]): Archive {
  const ids = new Set(archive.deleted);
  const rows = new Map(archive.items.map(item => [item.id, item]));
  let changed = false;
  for (const update of changes) {
    if (update.type === 'messages') {
      for (const raw of update.items) {
        const item = scMessage(raw);
        if (!item || item.sentAt < archive.start || item.sentAt > now() + 30 || ids.has(item.id) || rows.has(item.id)
          || (archive.cutoff && compare(item, archive.cutoff) >= 0)) continue;
        rows.set(item.id, item);
        changed = true;
      }
    } else {
      for (const rawId of update.ids) {
        const id = scId(rawId);
        if (!id || ids.has(id)) continue;
        ids.add(id);
        rows.delete(id);
        changed = true;
      }
    }
  }
  if (!changed) return archive;
  const ordered = [...rows.values()].sort(compare);
  const evicted = ordered[LIMIT];
  return {
    start: archive.start, items: ordered.slice(0, LIMIT), deleted: [...ids].slice(-1000),
    cutoff: evicted ? { id: evicted.id, sentAt: evicted.sentAt } : archive.cutoff, confirmed: true,
  };
}

async function storageBytes(keys: string | null): Promise<number> {
  if (typeof chrome.storage.local.getBytesInUse === 'function') {
    try { return await chrome.storage.local.getBytesInUse(keys); } catch { /* Firefox < 144 fallback */ }
  }
  const all = await chrome.storage.local.get(keys);
  return Object.entries(all).reduce((sum, [key, value]) => sum + bytes(key, value), 0);
}

async function legacyIndex(): Promise<RoomIndex> {
  const all = await chrome.storage.local.get(null);
  return Object.fromEntries(Object.entries(all).flatMap(([key, value]) => {
    const room = key.startsWith(PREFIX) && scId(key.slice(PREFIX.length));
    if (!room) return [];
    const start = (value as Archive | undefined)?.start;
    return [[room, { bytes: bytes(key, value), touched: plausibleStart(start) ? start * 1000 : 0 }]];
  }));
}

async function saveArchive(scope: Scope, changes: readonly Change[]): Promise<Archive | undefined> {
  const key = keyForRoom(scope.room);
  const stored = await chrome.storage.local.get([key, INDEX]);
  const previous = stored[key] as Archive | undefined;
  if (previous?.confirmed === true && plausibleStart(previous.start) && previous.start > scope.start) return;
  const current = archiveAt(previous, scope.start);
  const next = applyChanges(current, changes);
  if (next === current) return next;

  const existingIndex = stored[INDEX] as RoomIndex | undefined;
  const index = existingIndex && typeof existingIndex === 'object' && !Array.isArray(existingIndex)
    ? { ...existingIndex } : await legacyIndex();
  const used = await storageBytes(null);
  const previousBytes = previous === undefined ? 0 : bytes(key, previous);
  const previousIndexBytes = stored[INDEX] === undefined ? 0 : bytes(INDEX, stored[INDEX]);
  const quota = chrome.storage.local.QUOTA_BYTES ?? 10 * 1024 * 1024;
  // A withdrawal that shrinks the archive should still be writable under shared quota pressure.
  const ceiling = changes.every(change => change.type === 'delete')
    ? Math.max(quota - RESERVED_BYTES, Math.min(used, quota)) : quota - RESERVED_BYTES;
  while (next.items.length > 1 && bytes(key, next) > TOTAL_BYTES / 2) {
    const last = next.items.pop()!;
    next.cutoff = { id: last.id, sentAt: last.sentAt };
  }
  const nextBytes = bytes(key, next);
  index[scope.room] = { bytes: nextBytes, touched: Date.now() };
  const candidates = Object.entries(index).filter(([room]) => room !== scope.room)
    .sort(([, a], [, b]) => a.touched - b.touched);
  const evict: string[] = [];
  let reclaimed = 0;
  let total = Object.values(index).reduce((sum, room) => sum + room.bytes, 0);
  for (const [room, entry] of candidates) {
    const indexBytes = bytes(INDEX, index);
    if (total + indexBytes <= TOTAL_BYTES && Object.keys(index).length <= MAX_ROOMS
      && used - previousBytes - previousIndexBytes - reclaimed + nextBytes + indexBytes <= ceiling) break;
    delete index[room];
    const oldKey = keyForRoom(room);
    evict.push(oldKey);
    reclaimed += await storageBytes(oldKey);
    total -= entry.bytes;
  }
  const indexBytes = bytes(INDEX, index);
  if (total + indexBytes > TOTAL_BYTES
    || used - previousBytes - previousIndexBytes - reclaimed + nextBytes + indexBytes > ceiling) {
    throw new Error('SC archive storage budget exceeded');
  }
  if (evict.length) await chrome.storage.local.remove(evict);
  await chrome.storage.local.set({ [key]: next, [INDEX]: index });
  return next;
}

let writes: Promise<unknown> = Promise.resolve();

export function storeLiveSc(message: ScArchiveWrite, sender: chrome.runtime.MessageSender): Promise<Archive | undefined> {
  const { scope, changes } = message;
  const path = sender.url?.match(/^https:\/\/live\.bilibili\.com(\/\d+\/?)(?:[?#]|$)/)?.[1];
  const validChange = (change: unknown): change is Change => {
    if (!change || typeof change !== 'object') return false;
    const candidate = change as Change;
    if (candidate.room !== scope.room || (candidate.start !== 0 && candidate.start !== scope.start)) return false;
    return (candidate.type === 'messages' && Array.isArray(candidate.items))
      || (candidate.type === 'delete' && Array.isArray(candidate.ids));
  };
  if (sender.frameId !== 0 || !path || path !== scope?.path || !scId(scope.room)
    || !plausibleStart(scope.start) || !Array.isArray(changes) || changes.length > 1200
    || changes.some(change => !validChange(change))) {
    return Promise.reject(new Error('Invalid SC archive scope'));
  }
  // Background extension calls share one queue across tabs without using the site's LockManager.
  const write = writes.then(() => saveArchive(scope, changes));
  writes = write.catch(() => {});
  return write;
}
