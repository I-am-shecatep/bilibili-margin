/**
 * Local storage layer for live wallpapers: a Promise wrapper over IndexedDB (margin-wallpapers v2, three stores: meta/media/dirs),
 * providing wallpaper CRUD plus scene/web missing-item repair (check and write share one transaction, honoring AbortSignal for concurrent cancellation),
 * and syncing the library summary to chrome.storage.local + BroadcastChannel so the settings panel in the Bilibili content script reads it instantly.
 */
import {
  BG_WALLPAPER_ACCENT_KEY,
  BG_WALLPAPER_REV_KEY,
  BG_WALLPAPER_SUMMARY_KEY,
  WALLPAPER_CHANNEL,
  type WallpaperAccent,
  type WallpaperMeta,
  type WallpaperSummary,
  type WallpaperWebPackage,
} from '../shared/wallpaper';

const DB_NAME = 'margin-wallpapers';
const DB_VERSION = 2;
const STORE_META = 'meta';
const STORE_MEDIA = 'media';
const STORE_DIRS = 'dirs';

export interface WallpaperMediaRecord {
  id: string;
  blob?: Blob;
  thumb?: Blob;
  scenePkg?: Blob;
  webPackage?: WallpaperWebPackage;
  projectJson?: string;
}

export interface SavedScanDir {
  id: string;
  name: string;
  handle: FileSystemDirectoryHandle;
  lastScannedAt: number;
  lastCount: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_MEDIA)) db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_DIRS)) db.createObjectStore(STORE_DIRS, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error ?? new Error('无法打开动态壁纸数据库')); };
  });
  return dbPromise;
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 操作失败'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务中止'));
  });
}

export async function listWallpapers(): Promise<WallpaperMeta[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readonly');
  const all = await reqPromise(tx.objectStore(STORE_META).getAll()) as WallpaperMeta[];
  return all.sort((a, b) => b.addedAt - a.addedAt);
}

export async function getWallpaperMeta(id: string): Promise<WallpaperMeta | null> {
  if (!id) return null;
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readonly');
  const rec = await reqPromise(tx.objectStore(STORE_META).get(id)) as WallpaperMeta | undefined;
  return rec ?? null;
}

export async function getWallpaperMedia(id: string): Promise<WallpaperMediaRecord | null> {
  if (!id) return null;
  const db = await openDb();
  const tx = db.transaction(STORE_MEDIA, 'readonly');
  const rec = await reqPromise(tx.objectStore(STORE_MEDIA).get(id)) as WallpaperMediaRecord | undefined;
  return rec ?? null;
}

export async function putWallpaper(
  meta: WallpaperMeta,
  media: Omit<WallpaperMediaRecord, 'id'>,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_META, STORE_MEDIA], 'readwrite');
  tx.objectStore(STORE_META).put(meta);
  tx.objectStore(STORE_MEDIA).put({
    id: meta.id,
    blob: media.blob,
    thumb: media.thumb,
    scenePkg: media.scenePkg,
    webPackage: media.webPackage,
    projectJson: media.projectJson,
  } satisfies WallpaperMediaRecord);
  await txDone(tx);
}

/** Replace only a missing Scene package. The final check and writes share one transaction
 * so a concurrent rotation edit, reimport or deletion is respected. */
export async function repairWallpaperScene(
  id: string,
  workshopId: string,
  scenePkg: Blob,
  projectJson: string,
  poster: Blob | undefined,
  thumb: Blob | undefined,
  details: Pick<WallpaperMeta, 'dependencyId' | 'importNote'>,
  signal: AbortSignal,
): Promise<boolean> {
  const db = await openDb();
  signal.throwIfAborted();
  const tx = db.transaction([STORE_META, STORE_MEDIA], 'readwrite');
  const [meta, media] = await Promise.all([
    reqPromise<WallpaperMeta | undefined>(tx.objectStore(STORE_META).get(id)),
    reqPromise<WallpaperMediaRecord | undefined>(tx.objectStore(STORE_MEDIA).get(id)),
  ]);
  if (signal.aborted || !meta || meta.workshopId !== workshopId || meta.source !== 'steam-431960' || media?.scenePkg?.size || media?.webPackage) return false;
  tx.objectStore(STORE_META).put({
    ...meta, ...details, kind: 'scene-image', hasScenePkg: true, previewOnly: undefined,
    sceneSourceBytes: scenePkg.size, mime: poster?.type || 'image/webp', size: (poster?.size || 0) + scenePkg.size,
  } satisfies WallpaperMeta);
  tx.objectStore(STORE_MEDIA).put({ id, blob: poster, thumb, scenePkg, projectJson } satisfies WallpaperMediaRecord);
  await txDone(tx);
  return true;
}

/** Upgrade a legacy Web preset cover without changing selection, poster or rotation membership. */
export async function repairWallpaperWeb(
  id: string, workshopId: string, webPackage: WallpaperWebPackage, projectJson: string, signal: AbortSignal,
): Promise<boolean> {
  const project = JSON.parse(projectJson) as { dependency?: string };
  const size = Object.values(webPackage.files).reduce((sum, blob) => sum + blob.size, 0);
  if (!size || webPackage.entry !== 'index.html') return false;
  const db = await openDb();
  signal.throwIfAborted();
  const tx = db.transaction([STORE_META, STORE_MEDIA], 'readwrite');
  const [meta, media] = await Promise.all([
    reqPromise<WallpaperMeta | undefined>(tx.objectStore(STORE_META).get(id)),
    reqPromise<WallpaperMediaRecord | undefined>(tx.objectStore(STORE_MEDIA).get(id)),
  ]);
  if (signal.aborted || !meta || meta.source !== 'steam-431960' || meta.workshopId !== workshopId ||
    media?.scenePkg?.size || media?.webPackage || !['image', 'scene-image', 'web'].includes(meta.kind)) return false;
  const poster = media?.blob;
  tx.objectStore(STORE_META).put({ ...meta, kind: 'web', mime: poster?.type || 'image/webp',
    size: size + (poster?.size || 0), previewOnly: undefined, hasScenePkg: undefined, sceneSourceBytes: undefined,
    dependencyId: project.dependency ?? meta.dependencyId, importNote: undefined } satisfies WallpaperMeta);
  tx.objectStore(STORE_MEDIA).put({ ...media, id, blob: poster, webPackage, projectJson } satisfies WallpaperMediaRecord);
  await txDone(tx);
  return true;
}

export async function updateWallpaperMeta(id: string, patch: Partial<WallpaperMeta>): Promise<WallpaperMeta | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_META, 'readwrite');
  const store = tx.objectStore(STORE_META);
  const prev = await reqPromise(store.get(id)) as WallpaperMeta | undefined;
  if (!prev) return null;
  const next: WallpaperMeta = { ...prev, ...patch, id: prev.id };
  store.put(next);
  await txDone(tx);
  return next;
}

export async function deleteWallpaper(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_META, STORE_MEDIA], 'readwrite');
  tx.objectStore(STORE_META).delete(id);
  tx.objectStore(STORE_MEDIA).delete(id);
  await txDone(tx);
}

export async function totalWallpaperBytes(): Promise<number> {
  const all = await listWallpapers();
  return all.reduce((sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0), 0);
}

/** 将壁纸库精简摘要同步到 chrome.storage.local，让 B 站内容脚本里的设置面板立即可读。 */
export async function syncWallpaperSummary(activeId: string, replacedId?: string): Promise<WallpaperSummary> {
  const all = await listWallpapers();
  const active = all.find((w) => w.id === activeId) ?? all[0] ?? null;
  const summary: WallpaperSummary = {
    count: all.length,
    activeId: active?.id ?? '',
    activeTitle: active?.title ?? '',
    activeKind: active?.kind,
    rotationIds: all.filter((w) => w.inRotation).map((w) => w.id),
  };
  const payload: Record<string, unknown> = {
    [BG_WALLPAPER_SUMMARY_KEY]: summary,
    [BG_WALLPAPER_REV_KEY]: { ts: Date.now(), activeId: summary.activeId, replacedId: replacedId ?? '' },
  };
  if (active?.accent) payload[BG_WALLPAPER_ACCENT_KEY] = active.accent;
  await chrome.storage.local.set(payload);
  broadcastWallpaperChange(summary.activeId, replacedId);
  return summary;
}

export async function publishWallpaperAccent(colors: WallpaperAccent): Promise<void> {
  await chrome.storage.local.set({ [BG_WALLPAPER_ACCENT_KEY]: colors });
}

export function broadcastWallpaperChange(activeId?: string, replacedId?: string): void {
  try {
    const ch = new BroadcastChannel(WALLPAPER_CHANNEL);
    ch.postMessage({ type: 'changed', activeId: activeId ?? '', replacedId: replacedId ?? '' });
    ch.close();
  } catch { /* ignore */ }
}

export function makeWallpaperId(prefix = 'wp'): string {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rnd}`;
}

export async function listScanDirs(): Promise<SavedScanDir[]> {
  const db = await openDb();
  if (!db.objectStoreNames.contains(STORE_DIRS)) return [];
  const tx = db.transaction(STORE_DIRS, 'readonly');
  const all = await reqPromise(tx.objectStore(STORE_DIRS).getAll()) as SavedScanDir[];
  return all.sort((a, b) => b.lastScannedAt - a.lastScannedAt);
}

export async function saveScanDir(name: string, handle: FileSystemDirectoryHandle, lastCount: number): Promise<SavedScanDir> {
  const existing = await listScanDirs().catch(() => [] as SavedScanDir[]);
  let id = makeWallpaperId('dir');
  for (const item of existing) {
    let same = false;
    try { same = await item.handle.isSameEntry(handle); } catch { same = item.name === name; }
    if (same) { id = item.id; break; }
  }
  const rec: SavedScanDir = { id, name, handle, lastScannedAt: Date.now(), lastCount };
  const db = await openDb();
  const tx = db.transaction(STORE_DIRS, 'readwrite');
  tx.objectStore(STORE_DIRS).put(rec);
  await txDone(tx);
  return rec;
}

export async function deleteScanDir(id: string): Promise<void> {
  const db = await openDb();
  if (!db.objectStoreNames.contains(STORE_DIRS)) return;
  const tx = db.transaction(STORE_DIRS, 'readwrite');
  tx.objectStore(STORE_DIRS).delete(id);
  await txDone(tx);
}
