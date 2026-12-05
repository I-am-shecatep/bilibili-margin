import type { WallpaperAccent, WallpaperSource } from '../shared/wallpaper';
import { accentFromWeSchemeColor } from './accent';

export const VIDEO_EXTS = new Set(['.mp4', '.webm', '.m4v', '.mov', '.ogv']);
export const IMAGE_EXTS = new Set(['.gif', '.webp', '.png', '.jpg', '.jpeg', '.avif']);

const IGNORED_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '__pycache__', '.cache', '.vscode', '.idea',
  '$recycle.bin', 'system volume information', 'windows', 'programdata',
]);

/** Steam 客户端内部无关重型目录（避免用户选 D:\Steam 时误钻进几十万个游戏资源文件） */
const STEAM_NOISE_DIRS = new Set([
  'common', 'shadercache', 'downloading', 'temp', 'compatdata', 'sourcemods',
  'appcache', 'depotcache', 'dumps', 'logs', 'package', 'bin', 'config', 'userdata',
  'music', 'controller_base', 'graphics', 'public', 'resource', 'tenfoot', 'steamui',
]);

export interface WeProjectJson {
  title?: string;
  type?: string;
  file?: string;
  preview?: string;
  workshopid?: string | number;
  schemecolor?: string;
  general?: { supportsaudioprocessing?: boolean };
  preset?: Record<string, unknown>;
}

export type ScannedKind = 'video' | 'scene' | 'image';

export interface ScannedItem {
  key: string;
  title: string;
  kind: ScannedKind;
  source: WallpaperSource;
  workshopId?: string;
  /** 相对于所选根目录的路径（用于展示嵌套子目录位置） */
  relPath?: string;
  size: number;
  accent?: WallpaperAccent;
  /** Wallpaper Engine project.json 原文（用于 WebGL2 Scene 渲染读取属性与默认配色） */
  projectJson?: string;
  /** 仅按需读取：预览图 / 动图 */
  loadPreview: () => Promise<Blob | null>;
  /** 仅按需读取：视频 / 图片主文件或 scene.pkg */
  loadPrimary: () => Promise<{ blob: Blob; name: string } | null>;
}

export interface ScanStats {
  rootName: string;
  dirsVisited: number;
  filesVisited: number;
  found: number;
  skippedWeb: number;
  skippedApp: number;
  skippedInvalid: number;
  aborted: boolean;
  hitLimit: boolean;
}

export interface ScanResult {
  items: ScannedItem[];
  stats: ScanStats;
}

export interface ScanOptions {
  maxDepth?: number;
  maxItems?: number;
  signal?: AbortSignal;
  onProgress?: (stats: ScanStats) => void;
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

function stemOf(name: string): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/** 宽松解析 Wallpaper Engine `project.json`（剥离 BOM 与手改尾部逗号）。 */
export function parseProjectJson(text: string): WeProjectJson | null {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return null;
  try {
    const parsed = JSON.parse(clean);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as WeProjectJson) : null;
  } catch {
    try {
      const relaxed = clean.replace(/,\s*([}\]])/g, '$1');
      const parsed = JSON.parse(relaxed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as WeProjectJson) : null;
    } catch {
      return null;
    }
  }
}

function safeRelativeParts(rel: string | undefined): string[] | null {
  if (!rel || typeof rel !== 'string') return null;
  const trimmed = rel.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!trimmed || /^[a-zA-Z]:/.test(trimmed) || trimmed.includes('\0')) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) return null;
  return parts;
}

async function resolveHandleFile(dir: FileSystemDirectoryHandle, rel: string | undefined): Promise<FileSystemFileHandle | null> {
  const parts = safeRelativeParts(rel);
  if (!parts) return null;
  let cur: FileSystemDirectoryHandle = dir;
  try {
    for (let i = 0; i < parts.length - 1; i++) {
      cur = await cur.getDirectoryHandle(parts[i]);
    }
    return await cur.getFileHandle(parts[parts.length - 1]);
  } catch {
    return null;
  }
}

async function resolveSubdir(dir: FileSystemDirectoryHandle, parts: string[]): Promise<FileSystemDirectoryHandle | null> {
  let cur: FileSystemDirectoryHandle = dir;
  try {
    for (const part of parts) cur = await cur.getDirectoryHandle(part);
    return cur;
  } catch {
    return null;
  }
}

async function findFallbackPreviewHandle(dir: FileSystemDirectoryHandle): Promise<FileSystemFileHandle | null> {
  for (const name of ['preview.gif', 'preview.jpg', 'preview.png', 'preview.webp', 'preview.jpeg']) {
    try { return await dir.getFileHandle(name); } catch { /* continue */ }
  }
  return null;
}

type ProjectClassify =
  | { ok: true; kind: ScannedKind }
  | { ok: false; reason: 'web' | 'app' | 'invalid' };

function classifyWeProject(proj: WeProjectJson, fileExt: string): ProjectClassify {
  const rawType = String(proj.type || '').trim().toLowerCase();
  if (rawType === 'web') return { ok: false, reason: 'web' };
  if (rawType === 'application' || rawType === 'wallpaper_application') return { ok: false, reason: 'app' };
  if (rawType === 'video' || VIDEO_EXTS.has(fileExt)) return { ok: true, kind: 'video' };
  if (rawType === 'image' || IMAGE_EXTS.has(fileExt)) return { ok: true, kind: 'image' };
  if (rawType === 'scene' || fileExt === '.pkg' || fileExt === '.json' || !rawType) return { ok: true, kind: 'scene' };
  return { ok: false, reason: 'invalid' };
}

type InspectResult =
  | { status: 'not-project' }
  | { status: 'item'; item: ScannedItem }
  | { status: 'skipped'; reason: 'web' | 'app' | 'invalid' };

async function findScenePkgHandle(dir: FileSystemDirectoryHandle, projFile?: string): Promise<FileSystemFileHandle | null> {
  const candidates: string[] = ['scene.pkg'];
  if (projFile) {
    if (/\.pkg$/i.test(projFile)) candidates.unshift(projFile);
    else if (/\.json$/i.test(projFile)) candidates.push(projFile.replace(/\.json$/i, '.pkg'));
  }
  for (const c of candidates) {
    const hit = await resolveHandleFile(dir, c);
    if (hit) return hit;
  }
  let fallback: FileSystemFileHandle | null = null;
  let bestSize = -1;
  try {
    for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
      if (handle.kind === 'file' && /\.pkg$/i.test(name)) {
        const f = await (handle as FileSystemFileHandle).getFile().catch(() => null);
        if (f && f.size > bestSize) { bestSize = f.size; fallback = handle as FileSystemFileHandle; }
      }
    }
  } catch { /* ignore */ }
  return fallback;
}

type PresetMediaRank = { rel: string; score: number };

function presetMediaScore(rel: string, key: string): number {
  const ext = extOf(rel);
  if (VIDEO_EXTS.has(ext)) return 40;
  if (ext === '.gif') return 30;
  if (IMAGE_EXTS.has(ext)) return /background|wallpaper|image/i.test(key) ? 20 : 10;
  return 0;
}

/** 提取 Wallpaper Engine preset 项目中指向本地视频 / GIF / 高清底图的相对路径（按动态优先排序）。 */
function extractPresetMediaCandidates(proj: WeProjectJson): string[] {
  const preset = proj.preset;
  if (!preset || typeof preset !== 'object' || Array.isArray(preset)) return [];
  const ranked: PresetMediaRank[] = [];
  const seen = new Set<string>();
  for (const [key, val] of Object.entries(preset)) {
    if (typeof val !== 'string') continue;
    const parts = safeRelativeParts(val);
    if (!parts) continue;
    const norm = parts.join('/');
    if (seen.has(norm.toLowerCase())) continue;
    const score = presetMediaScore(norm, key);
    if (score <= 0) continue;
    seen.add(norm.toLowerCase());
    ranked.push({ rel: norm, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked.map((r) => r.rel);
}

async function findPresetMediaHandle(
  dir: FileSystemDirectoryHandle,
  proj: WeProjectJson,
): Promise<{ handle: FileSystemFileHandle; mediaType: 'video' | 'gif' | 'image' } | null> {
  for (const rel of extractPresetMediaCandidates(proj)) {
    const hit = await resolveHandleFile(dir, rel);
    if (hit) {
      const ext = extOf(rel);
      const mediaType = VIDEO_EXTS.has(ext) ? 'video' : ext === '.gif' ? 'gif' : 'image';
      return { handle: hit, mediaType };
    }
  }
  // 兜底检查 preset 常见资源目录 files/
  const filesDir = await resolveSubdir(dir, ['files']);
  if (!filesDir) return null;
  let best: { handle: FileSystemFileHandle; mediaType: 'video' | 'gif' | 'image'; rank: number; size: number } | null = null;
  try {
    for await (const [name, handle] of (filesDir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
      if (handle.kind !== 'file') continue;
      const ext = extOf(name);
      const rank = VIDEO_EXTS.has(ext) ? 3 : ext === '.gif' ? 2 : IMAGE_EXTS.has(ext) ? 1 : 0;
      if (!rank) continue;
      const f = await (handle as FileSystemFileHandle).getFile().catch(() => null);
      if (!f || f.size === 0) continue;
      if (!best || rank > best.rank || (rank === best.rank && f.size > best.size)) {
        best = {
          handle: handle as FileSystemFileHandle,
          mediaType: rank === 3 ? 'video' : rank === 2 ? 'gif' : 'image',
          rank,
          size: f.size,
        };
      }
    }
  } catch { /* ignore */ }
  return best ? { handle: best.handle, mediaType: best.mediaType } : null;
}

async function inspectProjectHandle(
  dir: FileSystemDirectoryHandle,
  dirName: string,
  relPath: string,
  inSteamTree: boolean,
): Promise<InspectResult> {
  let projHandle: FileSystemFileHandle;
  try { projHandle = await dir.getFileHandle('project.json'); }
  catch { return { status: 'not-project' }; }

  const projText = await (await projHandle.getFile()).text().catch(() => '');
  const proj = parseProjectJson(projText);
  if (!proj) return { status: 'skipped', reason: 'invalid' };

  const fileExt = proj.file ? extOf(proj.file) : '';
  const cls = classifyWeProject(proj, fileExt);
  if (!cls.ok) return { status: 'skipped', reason: cls.reason };
  let kind: ScannedKind = cls.kind;

  let [primaryHandle, previewHandle] = await Promise.all([
    kind === 'scene' ? findScenePkgHandle(dir, proj.file) : resolveHandleFile(dir, proj.file),
    resolveHandleFile(dir, proj.preview).then((handle) => handle ?? findFallbackPreviewHandle(dir)),
  ]);
  if (kind === 'image') previewHandle ??= primaryHandle;

  // 无 scene.pkg 的 Wallpaper Engine Preset（如《电摇》/《Landscape 圆音频》/《cool galaxy pt2》）：
  // 优先解析 preset.* / files/* 中的真实视频、GIF 动图或高清底图，避免误退化成静态 preview.jpg
  if (kind === 'scene' && !primaryHandle) {
    const presetMedia = await findPresetMediaHandle(dir, proj);
    if (presetMedia) {
      primaryHandle = presetMedia.handle;
      if (presetMedia.mediaType === 'video') {
        kind = 'video';
      } else if (presetMedia.mediaType === 'gif') {
        kind = 'image';
        previewHandle ??= presetMedia.handle;
      }
    } else if (previewHandle && extOf(previewHandle.name) === '.gif') {
      kind = 'image';
      primaryHandle = previewHandle;
    }
  }

  if (kind !== 'scene' && !primaryHandle) return { status: 'skipped', reason: 'invalid' };
  if (kind === 'scene' && !primaryHandle && !previewHandle) return { status: 'skipped', reason: 'invalid' };

  const workshopId = /^\d{5,15}$/.test(String(proj.workshopid ?? ''))
    ? String(proj.workshopid)
    : /^\d{5,15}$/.test(dirName) ? dirName : undefined;
  const source: WallpaperSource = inSteamTree || !!workshopId ? 'steam-431960' : 'folder';
  const title = (proj.title || '').trim() || (workshopId ? `Workshop ${workshopId}` : dirName);
  const accent = accentFromWeSchemeColor(proj.schemecolor) ?? undefined;
  const size = primaryHandle ? (await primaryHandle.getFile().catch(() => null))?.size ?? 0
    : previewHandle ? (await previewHandle.getFile().catch(() => null))?.size ?? 0 : 0;

  return {
    status: 'item',
    item: {
      key: workshopId ? `we-${workshopId}` : `dir-${relPath || dirName}`,
      title,
      kind,
      source,
      workshopId,
      relPath: relPath || dirName,
      size,
      accent,
      projectJson: projText || undefined,
      loadPreview: async () => (previewHandle ? previewHandle.getFile().catch(() => null) : null),
      loadPrimary: async () => {
        if (!primaryHandle) return null;
        const f = await primaryHandle.getFile().catch(() => null);
        return f ? { blob: f, name: f.name } : null;
      },
    },
  };
}

function sortScannedItems(items: ScannedItem[]): ScannedItem[] {
  const rank = (k: ScannedKind) => (k === 'video' ? 0 : k === 'scene' ? 1 : 2);
  return items.sort((a, b) => rank(a.kind) - rank(b.kind) || a.title.localeCompare(b.title, 'zh-CN'));
}

function shouldSkipDir(name: string, inSteamRoot: boolean): boolean {
  const lower = name.toLowerCase();
  if (IGNORED_DIRS.has(lower)) return true;
  if (inSteamRoot && STEAM_NOISE_DIRS.has(lower)) return true;
  return false;
}

/**
 * 若用户直接选了 Steam 上级目录（如 `D:\Steam` / `steamapps` / `workshop`），自动精准定位 `431960`，
 * 避免误扫 `steamapps/common` 里数十万个游戏文件。
 */
async function tryAutoLocateSteam431960(root: FileSystemDirectoryHandle): Promise<{
  dir: FileSystemDirectoryHandle;
  relPrefix: string;
} | null> {
  const candidates: string[][] = [
    ['steamapps', 'workshop', 'content', '431960'],
    ['workshop', 'content', '431960'],
    ['content', '431960'],
    ['431960'],
  ];
  for (const parts of candidates) {
    const hit = await resolveSubdir(root, parts);
    if (hit) return { dir: hit, relPrefix: parts.join('/') };
  }
  return null;
}

/**
 * 真正递归深度扫描 Chrome/Edge `FileSystemDirectoryHandle`：
 * - 选 `D:\Steam`、`steamapps`、`workshop` 或 `431960` 都能自动定位并扫出全部 WE 项目
 * - 选任意多级本地文件夹（如 `D:\壁纸\动漫\4K\...`）递归扫出全部子目录中的视频/图片与嵌套 WE 项目
 * - 遇到 WE 项目目录时不再钻入其内部 `shaders/`/`files/`，避免把辅助贴图误当成散装壁纸
 */
export async function scanDirectoryHandle(
  root: FileSystemDirectoryHandle,
  opts: ScanOptions = {},
): Promise<ScanResult> {
  const maxDepth = opts.maxDepth ?? 10;
  const maxItems = opts.maxItems ?? 5000;
  const signal = opts.signal;

  const stats: ScanStats = {
    rootName: root.name,
    dirsVisited: 0,
    filesVisited: 0,
    found: 0,
    skippedWeb: 0,
    skippedApp: 0,
    skippedInvalid: 0,
    aborted: false,
    hitLimit: false,
  };
  const items: ScannedItem[] = [];
  let lastReport = 0;
  const emitProgress = (force = false) => {
    if (!opts.onProgress) return;
    const now = performance.now();
    if (force || now - lastReport >= 80) {
      lastReport = now;
      opts.onProgress({ ...stats });
    }
  };

  // 若用户选了 Steam 上级目录，自动直达 431960 目录
  const locatedSteam = root.name !== '431960' ? await tryAutoLocateSteam431960(root) : null;
  const startDir = locatedSteam ? locatedSteam.dir : root;
  const startPrefix = locatedSteam ? locatedSteam.relPrefix : '';
  const rootLooksSteam = !!locatedSteam || root.name === '431960' || /steam|workshop|wallpaper/i.test(root.name);

  const walk = async (dir: FileSystemDirectoryHandle, relDir: string, depth: number): Promise<void> => {
    if (signal?.aborted) { stats.aborted = true; return; }
    if (items.length >= maxItems) { stats.hitLimit = true; return; }
    stats.dirsVisited++;
    emitProgress();

    const dirName = relDir ? relDir.split('/').pop()! : dir.name;
    const inSteamTree = rootLooksSteam || /(?:^|\/)431960(?:\/|$)/.test(relDir);

    // 1. 优先判定当前目录是否为 Wallpaper Engine 项目（含 project.json 则不再向下钻取内部贴图/脚本）
    const projRes = await inspectProjectHandle(dir, dirName, relDir, inSteamTree);
    if (projRes.status === 'item') {
      items.push(projRes.item);
      stats.found = items.length;
      emitProgress();
      return;
    }
    if (projRes.status === 'skipped') {
      if (projRes.reason === 'web') stats.skippedWeb++;
      else if (projRes.reason === 'app') stats.skippedApp++;
      else stats.skippedInvalid++;
      emitProgress();
      return;
    }

    // 2. 遍历当前目录的直属文件与子目录
    const subdirs: [string, FileSystemDirectoryHandle][] = [];
    const mediaFiles: [string, FileSystemFileHandle][] = [];
    try {
      for await (const [name, handle] of (dir as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
        if (signal?.aborted) { stats.aborted = true; return; }
        if (handle.kind === 'directory') {
          if (depth < maxDepth && !shouldSkipDir(name, rootLooksSteam)) {
            subdirs.push([name, handle as FileSystemDirectoryHandle]);
          }
        } else if (handle.kind === 'file') {
          stats.filesVisited++;
          const ext = extOf(name);
          if (VIDEO_EXTS.has(ext) || IMAGE_EXTS.has(ext)) {
            mediaFiles.push([name, handle as FileSystemFileHandle]);
          }
        }
      }
    } catch {
      return;
    }

    for (const [name, handle] of mediaFiles) {
      if (signal?.aborted) { stats.aborted = true; return; }
      if (items.length >= maxItems) { stats.hitLimit = true; return; }
      const ext = extOf(name);
      const kind: ScannedKind = VIDEO_EXTS.has(ext) ? 'video' : 'image';
      const file = await handle.getFile().catch(() => null);
      if (!file) continue;
      const itemRel = relDir ? `${relDir}/${name}` : name;
      items.push({
        key: `file-${itemRel}-${file.size}`,
        title: stemOf(name),
        kind,
        source: 'folder',
        relPath: relDir || undefined,
        size: file.size,
        loadPreview: async () => (kind === 'image' ? file : null),
        loadPrimary: async () => ({ blob: file, name: file.name }),
      });
      stats.found = items.length;
      emitProgress();
    }

    // 3. 分批并发递归子目录（每批 6 个，兼顾 I/O 吞吐与主线程流畅度）
    const BATCH = 12;
    for (let i = 0; i < subdirs.length; i += BATCH) {
      if (signal?.aborted) { stats.aborted = true; return; }
      if (items.length >= maxItems) { stats.hitLimit = true; return; }
      const slice = subdirs.slice(i, i + BATCH);
      await Promise.all(slice.map(([name, handle]) => {
        const nextRel = relDir ? `${relDir}/${name}` : name;
        return walk(handle, nextRel, depth + 1);
      }));
    }
  };

  await walk(startDir, startPrefix, 0);
  emitProgress(true);
  return { items: sortScannedItems(items), stats };
}

/**
 * Firefox / `<input webkitdirectory>` 降级方案：同样基于完整路径树做真正递归扫描。
 */
export async function scanFileList(
  files: FileList | File[],
  opts: ScanOptions = {},
): Promise<ScanResult> {
  const maxDepth = opts.maxDepth ?? 10;
  const maxItems = opts.maxItems ?? 5000;
  const signal = opts.signal;
  const list = Array.from(files);

  interface DirNode {
    path: string;
    name: string;
    depth: number;
    files: Map<string, File>;
    rawFiles: File[];
    children: Set<string>;
  }

  let rootName = '文件夹';
  const nodes = new Map<string, DirNode>();
  const ensureNode = (path: string, name: string, depth: number): DirNode => {
    let n = nodes.get(path);
    if (!n) {
      n = { path, name, depth, files: new Map(), rawFiles: [], children: new Set() };
      nodes.set(path, n);
    }
    return n;
  };
  ensureNode('', rootName, 0);

  for (const f of list) {
    const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);
    if (!parts.length) continue;
    if (parts.length > 1 && rootName === '文件夹') {
      rootName = parts[0];
      nodes.get('')!.name = rootName;
    }
    const relParts = parts.length > 1 ? parts.slice(1) : parts;
    const dirParts = relParts.slice(0, -1);
    const fileName = relParts[relParts.length - 1];

    let curPath = '';
    for (let i = 0; i < dirParts.length; i++) {
      const seg = dirParts[i];
      const nextPath = curPath ? `${curPath}/${seg}` : seg;
      ensureNode(curPath, curPath ? curPath.split('/').pop()! : rootName, i).children.add(nextPath);
      ensureNode(nextPath, seg, i + 1);
      curPath = nextPath;
    }
    const target = ensureNode(curPath, curPath ? curPath.split('/').pop()! : rootName, dirParts.length);
    target.files.set(fileName.toLowerCase(), f);
    target.rawFiles.push(f);
  }

  const stats: ScanStats = {
    rootName,
    dirsVisited: 0,
    filesVisited: 0,
    found: 0,
    skippedWeb: 0,
    skippedApp: 0,
    skippedInvalid: 0,
    aborted: false,
    hitLimit: false,
  };
  const items: ScannedItem[] = [];

  // 若选中了 Steam 上级目录，自动定位内部 431960 子树
  let startPath = '';
  for (const cand of ['steamapps/workshop/content/431960', 'workshop/content/431960', 'content/431960', '431960']) {
    if (nodes.has(cand)) { startPath = cand; break; }
  }
  const rootLooksSteam = !!startPath || rootName === '431960' || /steam|workshop|wallpaper/i.test(rootName);

  const findRelInSubtree = (basePath: string, rel?: string): File | null => {
    const parts = safeRelativeParts(rel);
    if (!parts) return null;
    const subDirParts = parts.slice(0, -1);
    const targetDir = [basePath, ...subDirParts].filter(Boolean).join('/');
    const targetFile = parts[parts.length - 1].toLowerCase();
    return nodes.get(targetDir)?.files.get(targetFile) ?? null;
  };

  const walkNode = async (dirPath: string, depth: number): Promise<void> => {
    if (signal?.aborted) { stats.aborted = true; return; }
    if (items.length >= maxItems) { stats.hitLimit = true; return; }
    const node = nodes.get(dirPath);
    if (!node) return;
    stats.dirsVisited++;

    const projFile = node.files.get('project.json');
    if (projFile) {
      const projText = await projFile.text().catch(() => '');
      const proj = parseProjectJson(projText);
      if (!proj) { stats.skippedInvalid++; return; }
      const fileExt = proj.file ? extOf(proj.file) : '';
      const cls = classifyWeProject(proj, fileExt);
      if (!cls.ok) {
        if (cls.reason === 'web') stats.skippedWeb++;
        else if (cls.reason === 'app') stats.skippedApp++;
        else stats.skippedInvalid++;
        return;
      }
      let kind: ScannedKind = cls.kind;
      const findNodePkg = (): File | null => {
        const direct = node.files.get('scene.pkg')
          ?? (fileExt === '.pkg' ? findRelInSubtree(dirPath, proj.file) : null)
          ?? (fileExt === '.json' && proj.file ? findRelInSubtree(dirPath, proj.file.replace(/\.json$/i, '.pkg')) : null);
        if (direct) return direct;
        let best: File | null = null;
        for (const f of node.rawFiles) {
          if (/\.pkg$/i.test(f.name) && (!best || f.size > best.size)) best = f;
        }
        return best;
      };
      const findNodePresetMedia = (): { file: File; mediaType: 'video' | 'gif' | 'image' } | null => {
        for (const rel of extractPresetMediaCandidates(proj)) {
          const hit = findRelInSubtree(dirPath, rel);
          if (hit) {
            const ext = extOf(rel);
            return { file: hit, mediaType: VIDEO_EXTS.has(ext) ? 'video' : ext === '.gif' ? 'gif' : 'image' };
          }
        }
        const filesNodePath = dirPath ? `${dirPath}/files` : 'files';
        const filesNode = nodes.get(filesNodePath);
        if (!filesNode) return null;
        let best: { file: File; mediaType: 'video' | 'gif' | 'image'; rank: number; size: number } | null = null;
        for (const f of filesNode.rawFiles) {
          const ext = extOf(f.name);
          const rank = VIDEO_EXTS.has(ext) ? 3 : ext === '.gif' ? 2 : IMAGE_EXTS.has(ext) ? 1 : 0;
          if (!rank || f.size === 0) continue;
          if (!best || rank > best.rank || (rank === best.rank && f.size > best.size)) {
            best = {
              file: f,
              mediaType: rank === 3 ? 'video' : rank === 2 ? 'gif' : 'image',
              rank,
              size: f.size,
            };
          }
        }
        return best ? { file: best.file, mediaType: best.mediaType } : null;
      };
      let primaryFile = kind === 'scene'
        ? findNodePkg()
        : findRelInSubtree(dirPath, proj.file);
      let previewFile = findRelInSubtree(dirPath, proj.preview)
        ?? node.files.get('preview.gif') ?? node.files.get('preview.jpg')
        ?? node.files.get('preview.png') ?? node.files.get('preview.webp') ?? node.files.get('preview.jpeg')
        ?? (kind === 'image' ? primaryFile : null);

      if (kind === 'scene' && !primaryFile) {
        const presetMedia = findNodePresetMedia();
        if (presetMedia) {
          primaryFile = presetMedia.file;
          if (presetMedia.mediaType === 'video') {
            kind = 'video';
          } else if (presetMedia.mediaType === 'gif') {
            kind = 'image';
            previewFile ??= presetMedia.file;
          }
        } else if (previewFile && extOf(previewFile.name) === '.gif') {
          kind = 'image';
          primaryFile = previewFile;
        }
      }

      if (kind !== 'scene' && !primaryFile) { stats.skippedInvalid++; return; }
      if (kind === 'scene' && !primaryFile && !previewFile) { stats.skippedInvalid++; return; }

      const folderName = node.name;
      const workshopId = /^\d{5,15}$/.test(String(proj.workshopid ?? ''))
        ? String(proj.workshopid)
        : /^\d{5,15}$/.test(folderName) ? folderName : undefined;
      const inSteamTree = rootLooksSteam || /(?:^|\/)431960(?:\/|$)/.test(dirPath);
      items.push({
        key: workshopId ? `we-${workshopId}` : `dir-${dirPath || folderName}`,
        title: (proj.title || '').trim() || (workshopId ? `Workshop ${workshopId}` : folderName),
        kind,
        source: inSteamTree || !!workshopId ? 'steam-431960' : 'folder',
        workshopId,
        relPath: dirPath || folderName,
        size: primaryFile?.size ?? previewFile?.size ?? 0,
        accent: accentFromWeSchemeColor(proj.schemecolor) ?? undefined,
        projectJson: projText || undefined,
        loadPreview: async () => previewFile,
        loadPrimary: async () => (primaryFile ? { blob: primaryFile, name: primaryFile.name } : null),
      });
      stats.found = items.length;
      opts.onProgress?.({ ...stats });
      return;
    }

    for (const f of node.rawFiles) {
      if (signal?.aborted) { stats.aborted = true; return; }
      if (items.length >= maxItems) { stats.hitLimit = true; return; }
      stats.filesVisited++;
      const ext = extOf(f.name);
      if (!VIDEO_EXTS.has(ext) && !IMAGE_EXTS.has(ext)) continue;
      const kind: ScannedKind = VIDEO_EXTS.has(ext) ? 'video' : 'image';
      const itemRel = dirPath ? `${dirPath}/${f.name}` : f.name;
      items.push({
        key: `file-${itemRel}-${f.size}`,
        title: stemOf(f.name),
        kind,
        source: 'folder',
        relPath: dirPath || undefined,
        size: f.size,
        loadPreview: async () => (kind === 'image' ? f : null),
        loadPrimary: async () => ({ blob: f, name: f.name }),
      });
      stats.found = items.length;
    }

    if (depth >= maxDepth) return;
    for (const childPath of node.children) {
      const childName = childPath.split('/').pop() || '';
      if (shouldSkipDir(childName, rootLooksSteam)) continue;
      await walkNode(childPath, depth + 1);
    }
  };

  await walkNode(startPath, 0);
  opts.onProgress?.({ ...stats });
  return { items: sortScannedItems(items), stats };
}
