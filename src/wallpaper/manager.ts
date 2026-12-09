/**
 * Wallpaper-library manager page (wallpaper.html entry, extension-page environment): local file/URL import, Steam Workshop directory scanning
 * (we-scanner), scene.pkg unpacking into the library, media probing for accent colors, IntersectionObserver lazy-loading queue for thumbnails,
 * rotation/sound controls, and an embedded stage iframe for live preview; scan and repair tasks can be cancelled via AbortController, and objectURLs are revoked immediately after use.
 */
import { stillScenePoster } from './scene-poster';
import { trackWallpaperPointer } from '../shared/wallpaper-pointer';
import { DEFAULTS, loadSettings, onSettingsChange, saveSettings, type Settings } from '../shared/settings';
import {
  WALLPAPER_ACCENT_VERSION,
  WALLPAPER_RATES,
  WALLPAPER_ROTATES,
  clampWallpaperBlur,
  clampWallpaperRate,
  formatBytes,
  isSafeHttpsMediaUrl,
  pickAccentForeground,
  type StageToParentMessage,
  type WallpaperAccent,
  type WallpaperFit,
  type WallpaperKind,
  type WallpaperMeta,
  type WallpaperWebPackage,
  type WallpaperRotate,
} from '../shared/wallpaper';
import { extractAccentFromMedia, extractAccentFromRgbaSamples, hasOpaquePixels, sampleMediaFrame } from './accent';
import {
  deleteScanDir,
  deleteWallpaper,
  getWallpaperMedia,
  listScanDirs,
  listWallpapers,
  makeWallpaperId,
  putWallpaper,
  repairWallpaperScene,
  repairWallpaperWeb,
  saveScanDir,
  syncWallpaperSummary,
  totalWallpaperBytes,
  updateWallpaperMeta,
  type SavedScanDir,
} from './db';
import { wireWallpaperAudio } from './audio-control';
import { extractSceneFromPkg, MAX_PKG_ENTRY_BYTES, readScenePackageIndex, type PkgArchive } from './pkg-scene';
import { IMAGE_EXTS, VIDEO_EXTS, parseProjectJson, scanDirectoryHandle, scanFileList, type ScanStats, type ScannedItem, type ScannedKind } from './we-scanner';

const KIND_LABELS: Record<WallpaperKind, string> = {
  video: '视频',
  web: '网页壁纸',
  'scene-video': 'Scene 视频',
  'scene-image': '静态底图',
  image: '图片',
  url: '链接',
};

type PlaybackState = Extract<StageToParentMessage, { margin: 'wp-state' }>;
let playback: PlaybackState | undefined;

function badgeLabelOf(item: WallpaperMeta): string {
  if (playback?.id === item.id) {
    if (playback.status === 'error') return '无法播放';
    if (playback.reason === 'unsupported-web-browser') return '当前浏览器仅支持封面';
    if (playback.sceneFallback) return '仅静态封面';
    if (playback.reason === 'loading-scene') return item.kind === 'web' ? '正在加载网页壁纸' : '正在加载场景';
    if (item.kind === 'web') return playback.status === 'paused' ? '网页壁纸已暂停' : '网页壁纸';
    if (item.hasScenePkg) return playback.status === 'paused' ? '场景已暂停' : '实时场景';
  }
  if (item.kind === 'scene-image' && item.hasScenePkg) return 'Scene 场景';
  if (item.previewOnly) return '仅静态封面';
  if (item.kind === 'scene-image') return '静态底图';
  if (item.mime === 'image/gif') return 'GIF 动图';
  return KIND_LABELS[item.kind];
}

const ROTATE_LABELS: Record<WallpaperRotate, string> = {
  off: '关闭',
  visit: '进页',
  '5m': '5分',
  '15m': '15分',
  '30m': '30分',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const stageWrap = $<HTMLDivElement>('stageWrap');
const stageFrame = $<HTMLIFrameElement>('stageFrame');
const statsEl = $<HTMLDivElement>('stats');
const controlsEl = $<HTMLDivElement>('controls');
const uploadBtn = $<HTMLButtonElement>('uploadBtn');
const scanBtn = $<HTMLButtonElement>('scanBtn');
const urlToggleBtn = $<HTMLButtonElement>('urlToggleBtn');
const fileInput = $<HTMLInputElement>('fileInput');
const dirInput = $<HTMLInputElement>('dirInput');
const copyPathBtn = $<HTMLButtonElement>('copyPathBtn');
const steamPath = $<HTMLSpanElement>('steamPath');
const urlBox = $<HTMLElement>('urlBox');
const urlInput = $<HTMLInputElement>('urlInput');
const urlTitle = $<HTMLInputElement>('urlTitle');
const urlSaveBtn = $<HTMLButtonElement>('urlSaveBtn');
const urlCancelBtn = $<HTMLButtonElement>('urlCancelBtn');
const scanSection = $<HTMLElement>('scanSection');
const scanCountEl = $<HTMLSpanElement>('scanCount');
const scanMetaEl = $<HTMLDivElement>('scanMeta');
const scanSearch = $<HTMLInputElement>('scanSearch');
const scanFilterEl = $<HTMLDivElement>('scanFilter');
const scanClearBtn = $<HTMLButtonElement>('scanClearBtn');
const scanGrid = $<HTMLDivElement>('scanGrid');
const scanMoreEl = $<HTMLDivElement>('scanMore');
const savedDirsEl = $<HTMLDivElement>('savedDirs');
const libCountEl = $<HTMLSpanElement>('libCount');
const libGrid = $<HTMLDivElement>('libGrid');
const modeToggleBtn = $<HTMLButtonElement>('modeToggleBtn');
const themeToggleBtn = document.getElementById('themeToggleBtn') as HTMLButtonElement | null;
const statusEl = $<HTMLDivElement>('status');

const SCAN_PAGE_SIZE = 60;

let settings: Settings = DEFAULTS;
let library: WallpaperMeta[] = [];
let savedDirs: SavedScanDir[] = [];
let scanned: ScannedItem[] = [];
let lastScanStats: ScanStats | null = null;
let scanKindFilter: 'all' | ScannedKind = 'all';
let scanLimit = SCAN_PAGE_SIZE;
let scanAbort: AbortController | null = null;
let scanningActive = false;
let repairAbort: AbortController | null = null;
let repairProgress = '';
let repairNotes: string[] = [];
let stageReady = false;
let statusTimer = 0;
const libObjectUrls = new Set<string>();
const scanObjectUrls = new Set<string>();
let libraryRender = 0;
const scanThumbCache = new WeakMap<ScannedItem, Promise<Blob | null>>();
const legacySceneThumbs = new Map<string, Promise<Blob | undefined>>();
const mediaMediaQuery = matchMedia('(prefers-color-scheme: dark)');

function showStatus(msg: string): void {
  statusEl.textContent = msg;
  statusEl.classList.add('on');
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => statusEl.classList.remove('on'), 2800);
}

function trackUrl(blob: Blob, urls: Set<string>): string {
  const url = URL.createObjectURL(blob);
  urls.add(url);
  return url;
}

function revokeUrls(urls: Set<string>): void {
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
}

function applyTheme(): void {
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && mediaMediaQuery.matches);
  const de = document.documentElement;
  de.dataset.theme = dark ? 'dark' : 'light';
  de.dataset.glass = settings.glass || 'soft';
  de.dataset.glassPreset = settings.glassPreset || 'clear';
  if (themeToggleBtn) {
    themeToggleBtn.textContent = dark ? '浅色纸面' : '深色墨境';
    themeToggleBtn.setAttribute('aria-label', dark ? '切换到浅色主题' : '切换到深色主题');
  }
  const active = library.find((w) => w.id === settings.bg.wallpaperId) ?? library[0];
  if (settings.accent === 'wallpaper' && active?.accent) {
    de.style.setProperty('--accent', active.accent[0]);
    de.style.setProperty('--accent-text', dark ? active.accent[2] : active.accent[1]);
    de.style.setProperty('--accent-fg', pickAccentForeground(active.accent[0]));
  } else {
    de.style.removeProperty('--accent');
    de.style.removeProperty('--accent-text');
    de.style.removeProperty('--accent-fg');
  }
}

function syncStage(): void {
  const isWall = settings.bg.mode === 'wallpaper' && library.length > 0;
  stageWrap.dataset.off = String(!isWall);
  document.body.dataset.bg = isWall ? 'wallpaper' : 'off';
  stageWrap.style.setProperty('--bg-o', String(settings.bg.intensity));
  if (!stageReady || !stageFrame.contentWindow) return;
  stageFrame.contentWindow.postMessage({
    margin: 'wp-config',
    config: {
      wallpaperId: settings.bg.wallpaperId || library[0]?.id || '',
      blur: clampWallpaperBlur(settings.bg.blur),
      fit: settings.bg.fit === 'contain' ? 'contain' : 'cover',
      rate: clampWallpaperRate(settings.bg.rate),
      rotate: settings.bg.rotate ?? 'off',
      paused: !isWall || document.hidden,
      reducedMotion: settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches,
    },
  }, location.origin);
}

async function waitVideoEvent(video: HTMLVideoElement, event: string, timeoutMs: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => cleanup(false), timeoutMs);
    const onOk = () => cleanup(true);
    const onErr = () => cleanup(false);
    const cleanup = (ok: boolean) => {
      clearTimeout(timer);
      video.removeEventListener(event, onOk);
      video.removeEventListener('error', onErr);
      resolve(ok);
    };
    video.addEventListener(event, onOk, { once: true });
    video.addEventListener('error', onErr, { once: true });
  });
}

async function waitNextVideoFrame(video: HTMLVideoElement): Promise<void> {
  const vWithRvfc = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  if (typeof vWithRvfc.requestVideoFrameCallback === 'function') {
    await new Promise<void>((resolve) => {
      let handle = 0;
      const timer = window.setTimeout(() => {
        if (handle) vWithRvfc.cancelVideoFrameCallback?.(handle);
        resolve();
      }, 1500);
      handle = vWithRvfc.requestVideoFrameCallback!(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    return;
  }
  await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
}

/** 对视频执行单帧或 3 关键帧采样：自动跳过片头黑场，合并多帧直方图提取真实主色，并取最活跃帧截缩略图。 */
async function probeVideoFrames(
  video: HTMLVideoElement,
  width: number,
  height: number,
  quickThumbOnly: boolean,
  skipThumb?: boolean,
): Promise<{ thumb?: Blob; accent?: WallpaperAccent }> {
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const targets = quickThumbOnly || dur < 1.5
    ? [dur > 0.25 ? Math.min(0.4, dur * 0.18) : 0]
    : [Math.min(1.2, dur * 0.15), dur * 0.42, dur * 0.7];

  const samples: { rgba: Uint8ClampedArray; width: number; height: number; energy: number }[] = [];
  let bestThumb: Blob | undefined;
  let bestEnergy = -1;

  const ensureSample = async () => {
    let s = sampleMediaFrame(video);
    if (!s) {
      try {
        await video.play();
        await waitNextVideoFrame(video);
      } catch { /* ignore */ } finally {
        video.pause();
      }
      s = sampleMediaFrame(video);
    }
    return s;
  };

  for (const t of targets) {
    if (t > 0) {
      const seeked = waitVideoEvent(video, 'seeked', 2500);
      try { video.currentTime = t; } catch { /* ignore */ }
      await seeked;
    }
    const s = await ensureSample();
    if (!s) continue;
    samples.push(s);
    if (!skipThumb && s.energy > bestEnergy) {
      bestEnergy = s.energy;
      bestThumb = await captureThumb(video, width, height);
    }
  }

  const accent = samples.length ? extractAccentFromRgbaSamples(samples) : undefined;
  return { thumb: bestThumb, accent };
}

/** 为视频或高清图片生成轻量 480w WebP 缩略图并同步提取感知色度强调色。 */
async function probeMedia(
  blob: Blob,
  isVideo: boolean,
  { quickThumbOnly = false, skipThumb = false }: { quickThumbOnly?: boolean; skipThumb?: boolean } = {},
): Promise<{
  thumb?: Blob;
  accent?: WallpaperAccent;
  width?: number;
  height?: number;
  playable: boolean;
}> {
  const url = URL.createObjectURL(blob);
  try {
    if (isVideo) {
      const video = document.createElement('video');
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.preload = 'auto';
      try {
        const loadedPromise = waitVideoEvent(video, 'loadeddata', 8000);
        video.src = url;
        video.load();
        const loaded = await loadedPromise;
        if (!loaded || !video.videoWidth || !video.videoHeight) return { playable: false };
        const width = video.videoWidth;
        const height = video.videoHeight;
        const { thumb, accent } = await probeVideoFrames(video, width, height, quickThumbOnly, skipThumb);
        return { thumb, accent, width, height, playable: true };
      } finally {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    }
    const img = new Image();
    img.decoding = 'async';
    const loaded = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 8000);
      const done = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = url;
    });
    if (!loaded || !img.naturalWidth || !img.naturalHeight) return { playable: false };
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    const accent = extractAccentFromMedia(img) ?? undefined;
    const thumb = skipThumb ? undefined : blob.type === 'image/gif' ? blob : await captureThumb(img, width, height);
    return { thumb, accent, width, height, playable: true };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function captureThumb(source: CanvasImageSource, w: number, h: number): Promise<Blob | undefined> {
  try {
    const scale = Math.min(1, 480 / Math.max(1, w));
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.drawImage(source, 0, 0, cw, ch);
    if (!hasOpaquePixels(ctx.getImageData(0, 0, cw, ch).data)) return undefined;
    return await new Promise<Blob | undefined>((resolve) => {
      c.toBlob((b) => resolve(b ?? undefined), 'image/webp', 0.8);
    });
  } catch {
    return undefined;
  }
}

function makeSeg<T extends string>(
  options: [T, string][],
  current: T,
  label: string,
  onPick: (value: T) => void,
): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'seg';
  el.setAttribute('role', 'radiogroup');
  el.setAttribute('aria-label', label);
  for (const [val, text] of options) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(val === current));
    btn.textContent = text;
    btn.onclick = () => {
      for (const child of el.children) child.setAttribute('aria-checked', String(child === btn));
      onPick(val);
    };
    el.append(btn);
  }
  return el;
}

function renderControls(): void {
  controlsEl.replaceChildren();

  const makeSlider = (title: string, min: number, max: number, step: number, value: number, fmt: (n: number) => string, onInput: (n: number) => void, onCommit: (n: number) => void) => {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl';
    const head = document.createElement('div');
    head.className = 'ctrl-head';
    const lbl = document.createElement('strong');
    lbl.textContent = title;
    const val = document.createElement('span');
    val.className = 'ctrl-val';
    val.textContent = fmt(value);
    head.append(lbl, val);
    const setPct = (n: number) => {
      const pct = max > min ? Math.max(0, Math.min(100, ((n - min) / (max - min)) * 100)) : 0;
      input.style.setProperty('--p', `${pct.toFixed(1)}%`);
    };
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.setAttribute('aria-label', title);
    setPct(value);
    input.oninput = () => {
      const n = Number(input.value);
      val.textContent = fmt(n);
      setPct(n);
      onInput(n);
    };
    input.onchange = () => onCommit(Number(input.value));
    const track = document.createElement('div');
    track.className = 'slider';
    track.append(input);
    wrap.append(head, track);
    return wrap;
  };

  controlsEl.append(
    makeSlider(
      '背景强度',
      0, 1, 0.05, settings.bg.intensity,
      (n) => `${Math.round(n * 100)}%`,
      (n) => stageWrap.style.setProperty('--bg-o', String(n)),
      (n) => void saveSettings({ bg: { intensity: n } }),
    ),
    makeSlider(
      '背景模糊度',
      0, 24, 1, clampWallpaperBlur(settings.bg.blur),
      (n) => `${n}px`,
      (n) => {
        settings = { ...settings, bg: { ...settings.bg, blur: n } };
        syncStage();
      },
      (n) => void saveSettings({ bg: { blur: n } }),
    ),
  );

  const addSegCtrl = <T extends string>(title: string, opts: [T, string][], current: T, onPick: (v: T) => void) => {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl';
    const head = document.createElement('div');
    head.className = 'ctrl-head';
    const lbl = document.createElement('strong');
    lbl.textContent = title;
    head.append(lbl);
    wrap.append(head, makeSeg(opts, current, title, onPick));
    controlsEl.append(wrap);
  };

  addSegCtrl<WallpaperFit>(
    '画面适配',
    [['cover', '铺满裁切'], ['contain', '完整显示']],
    settings.bg.fit === 'contain' ? 'contain' : 'cover',
    (fit) => void saveSettings({ bg: { fit } }),
  );

  addSegCtrl<string>(
    '播放速度',
    WALLPAPER_RATES.map((r) => [String(r), `${r}×`]),
    String(clampWallpaperRate(settings.bg.rate)),
    (v) => void saveSettings({ bg: { rate: Number(v) } }),
  );

  addSegCtrl<WallpaperRotate>(
    '多壁纸轮播',
    WALLPAPER_ROTATES.map((r) => [r, ROTATE_LABELS[r]]),
    settings.bg.rotate ?? 'off',
    (rotate) => void saveSettings({ bg: { rotate } }),
  );

  addSegCtrl<'on' | 'off'>(
    '壁纸动态取色',
    [['off', '关闭'], ['on', '联动主题色']],
    settings.accent === 'wallpaper' ? 'on' : 'off',
    (v) => void saveSettings({ accent: v === 'on' ? 'wallpaper' : 'classic' }),
  );
}

async function renderStats(): Promise<void> {
  const bytes = await totalWallpaperBytes().catch(() => 0);
  const active = library.find((w) => w.id === settings.bg.wallpaperId) ?? library[0];
  statsEl.replaceChildren();
  const dot = document.createElement('span');
  dot.className = 'stats-dot';
  const text = document.createElement('span');
  const modeText = settings.bg.mode === 'wallpaper' ? (active ? `当前生效：${active.title}` : '未选壁纸') : '动态壁纸未开启';
  const reduced = settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reducedNote = settings.bg.mode === 'wallpaper' && reduced ? ' | 已因「减少动画」暂停动态' : '';
  text.textContent = `${modeText} | 共 ${library.length} 项 | 已用 ${formatBytes(bytes)}${reducedNote}`;
  statsEl.append(dot, text);
  if (!lastScanStats && library.some(item => item.source === 'steam-431960' && item.workshopId)) {
    const locate = document.createElement('button');
    locate.type = 'button';
    locate.className = 'btn ghost-quiet small';
    locate.textContent = '扫描原目录以修复旧场景';
    locate.onclick = () => scanBtn.click();
    statsEl.append(locate);
  }
  modeToggleBtn.textContent = settings.bg.mode === 'wallpaper' ? '暂停动态壁纸' : '启用动态壁纸';
  modeToggleBtn.classList.toggle('mode-live', settings.bg.mode === 'wallpaper');
}

async function activateWallpaper(id: string): Promise<void> {
  const cached = library.find(item => item.id === id);
  const retryable = cached?.kind === 'web' || cached?.hasScenePkg || cached?.kind === 'video' || cached?.kind === 'scene-video' ||
    (cached?.kind === 'url' && cached.mime.startsWith('video/'));
  let reload = !!retryable && playback?.id === id && (playback.status === 'error' || !!playback.sceneFallback);
  if (cached?.workshopId) {
    const source = scanned.find(item => item.workshopId === cached.workshopId);
    if (source?.kind === 'web' && (cached.kind !== 'web' || reload)) {
      try {
        if (await restoreMissingProject(cached, source, new AbortController().signal) === 'repaired') reload = true;
      } catch (err) {
        showStatus(`保留原缓存：${describeImportError(err)}`);
        return;
      }
    }
    if (source?.kind === 'scene' && !cached.hasScenePkg && (
      cached.sceneSourceBytes !== source.size || source.importNote !== cached.importNote ||
      source.dependencyId !== cached.dependencyId || (source.dependencyId && source.scenePackage)
    )) {
      if (source.scenePackage) {
        try {
          const result = await restoreMissingProject(cached, source, new AbortController().signal);
          if (result === 'repaired') reload = true;
        } catch (err) {
          showStatus(`保留原缓存：${describeImportError(err)}`);
          return;
        }
      } else if (cached.kind === 'image' || cached.previewOnly) {
        await importScannedItem(source, true);
        return;
      }
    }
  }
  settings = await saveSettings({ bg: { mode: 'wallpaper', wallpaperId: id } });
  await syncWallpaperSummary(id, reload ? id : undefined);
  applyTheme();
  syncStage();
  await renderLibrary();
  showStatus('已切换动态壁纸，B 站页面已同步');
}

async function renderLibrary(): Promise<void> {
  const run = ++libraryRender;
  const records = await listWallpapers().catch(() => []);
  if (run !== libraryRender) return;
  library = records;
  libCountEl.textContent = library.length ? `${library.length} 项` : '空';
  libraryThumbObserver.disconnect();
  revokeUrls(libObjectUrls);
  libGrid.replaceChildren();
  await renderStats();
  if (run !== libraryRender) return;
  applyTheme();
  syncStage();

  if (!library.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.style.gridColumn = '1 / -1';
    const strong = document.createElement('strong');
    strong.textContent = '还没有导入任何动态壁纸';
    const p = document.createElement('span');
    p.textContent = '点击上方「导入本地视频 / 图片」、拖拽 MP4/WebM/GIF 到此处，或选择 Steam Wallpaper Engine（431960）文件夹开始使用。';
    empty.append(strong, p);
    libGrid.append(empty);
    return;
  }

  const activeId = settings.bg.wallpaperId || library[0].id;

  for (const item of library) {
    const isActive = settings.bg.mode === 'wallpaper' && item.id === activeId;
    const card = document.createElement('article');
    card.className = 'wcard';
    card.dataset.id = item.id;
    card.dataset.active = String(isActive);

    const thumb = document.createElement('div') as HTMLDivElement & { __loadThumb?: () => void };
    thumb.className = 'wthumb';
    thumb.tabIndex = 0;
    thumb.setAttribute('role', 'button');
    thumb.setAttribute('aria-label', `应用壁纸：${item.title}`);
    thumb.onclick = () => void activateWallpaper(item.id);
    thumb.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void activateWallpaper(item.id); } };

    const ph = document.createElement('div');
    ph.className = 'wthumb-empty';
    ph.textContent = KIND_LABELS[item.kind];
    thumb.append(ph);

    const legacyScene = item.sceneSourceBytes === undefined && (item.kind === 'scene-image' || item.kind === 'scene-video');
    thumb.__loadThumb = () => enqueueThumbJob(async () => {
      if (!card.isConnected) return;
      const rec = await getWallpaperMedia(item.id).catch(() => null);
      if (!card.isConnected) return;
      let previewBlob = rec?.thumb ?? (item.kind === 'image' || item.kind === 'scene-image' || item.kind === 'web' ? rec?.blob : undefined);
      if (previewBlob && (legacyScene || (item.kind === 'web' && /gif|webp|apng/i.test(previewBlob.type)))) {
        let still = legacySceneThumbs.get(item.id);
        if (!still) {
          still = stillScenePoster(previewBlob, 480).catch(() => undefined);
          legacySceneThumbs.set(item.id, still);
        }
        previewBlob = await still;
        if (!card.isConnected) return;
      }
      if (previewBlob) {
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.src = trackUrl(previewBlob, libObjectUrls);
        ph.replaceWith(img);
      } else if (item.kind === 'url' && item.url && !item.mime.startsWith('video/')) {
        const img = document.createElement('img');
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.src = item.url;
        ph.replaceWith(img);
      }
    });
    libraryThumbObserver.observe(thumb);

    const badge = document.createElement('span');
    badge.className = 'wbadge';
    badge.textContent = badgeLabelOf(item);
    if (item.importNote) badge.title = item.importNote;
    thumb.append(badge);

    if (isActive) {
      const act = document.createElement('span');
      act.className = 'wactive';
      act.textContent = '使用中';
      thumb.append(act);
    }

    if (item.size > 0) {
      const sz = document.createElement('span');
      sz.className = 'wsize';
      sz.textContent = formatBytes(item.size);
      thumb.append(sz);
    }

    const body = document.createElement('div');
    body.className = 'wbody';

    const titleRow = document.createElement('div');
    titleRow.className = 'wtitle-row';
    if (item.accent) {
      const dot = document.createElement('span');
      dot.className = 'wdot';
      dot.style.background = item.accent[0];
      dot.title = `壁纸主色 ${item.accent[0]}`;
      titleRow.append(dot);
    }
    const h3 = document.createElement('h3');
    h3.className = 'wtitle';
    h3.textContent = item.title;
    h3.title = item.title;
    titleRow.append(h3);

    const foot = document.createElement('div');
    foot.className = 'wfoot';
    const metaText = document.createElement('span');
    metaText.className = 'wmeta';
    metaText.textContent = item.width && item.height
      ? `${item.width}×${item.height}`
      : item.workshopId ? `WE #${item.workshopId}` : item.source === 'url' ? 'HTTPS' : '本地';

    const acts = document.createElement('div');
    acts.className = 'wacts';

    const rotBtn = document.createElement('button');
    rotBtn.type = 'button';
    rotBtn.className = 'btn small';
    rotBtn.setAttribute('aria-pressed', String(item.inRotation));
    rotBtn.textContent = item.inRotation ? '轮播中' : '加入轮播';
    rotBtn.onclick = async (e) => {
      e.stopPropagation();
      const next = !item.inRotation;
      await updateWallpaperMeta(item.id, { inRotation: next });
      await syncWallpaperSummary(settings.bg.wallpaperId || '');
      await renderLibrary();
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn small danger';
    delBtn.textContent = '删除';
    delBtn.onclick = async (e) => {
      e.stopPropagation();
      await deleteWallpaper(item.id);
      legacySceneThumbs.delete(item.id);
      const remaining = await listWallpapers();
      const nextId = settings.bg.wallpaperId === item.id ? (remaining[0]?.id ?? '') : (settings.bg.wallpaperId ?? '');
      if (!remaining.length && settings.bg.mode === 'wallpaper') {
        settings = await saveSettings({ bg: { mode: 'off', wallpaperId: '' } });
      } else if (nextId !== settings.bg.wallpaperId) {
        settings = await saveSettings({ bg: { wallpaperId: nextId } });
      }
      await syncWallpaperSummary(nextId);
      await renderLibrary();
      renderScanGrid();
      showStatus(`已移除「${item.title}」`);
    };

    acts.append(rotBtn, delBtn);
    foot.append(metaText, acts);
    body.append(titleRow, foot);
    card.append(thumb, body);
    libGrid.append(card);
  }
}

/** 读取文件头魔数，确保 GIF / PNG / JPEG / WebP 的 MIME 不被文件名或浏览器空类型误判。 */
async function sniffImageMime(blob: Blob): Promise<string | null> {
  try {
    const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
    if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  } catch { /* ignore */ }
  return null;
}

/** 规范 MIME，将磁盘 File 拷贝为独立 Blob，避免刷新或跨帧后句柄失效。 */
async function detachBlob(blob: Blob, mime: string): Promise<Blob> {
  if (!(blob instanceof File)) return blob.type === mime ? blob : blob.slice(0, blob.size, mime);
  try {
    const buf = await blob.arrayBuffer();
    return new Blob([buf], { type: mime });
  } catch {
    return blob.slice(0, blob.size, mime);
  }
}

function describeImportError(err: unknown): string {
  const name = (err as DOMException)?.name || '';
  if (name === 'QuotaExceededError') return '浏览器本地存储空间不足，请先删除几张大体积视频壁纸后再试';
  if (name === 'NotReadableError') return '文件读取失败，请确认磁盘文件存在且未被占用';
  return (err as Error)?.message || '读取或写入本地库失败';
}

async function importLocalFiles(files: FileList | File[]): Promise<void> {
  const list = Array.from(files);
  if (!list.length) return;
  let lastId = '';
  let count = 0;
  let failedMsg = '';
  for (const file of list) {
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    const isVideo = file.type.startsWith('video/') || VIDEO_EXTS.has(ext);
    const isImage = file.type.startsWith('image/') || IMAGE_EXTS.has(ext);
    if (!isVideo && !isImage) continue;

    try {
      showStatus(`正在导入 ${file.name}…`);
      const sniffed = isVideo ? null : await sniffImageMime(file);
      const resolvedMime = sniffed
        ?? (file.type && file.type !== 'application/octet-stream'
          ? file.type
          : (isVideo ? 'video/mp4' : 'image/webp'));
      const storedBlob = await detachBlob(file, resolvedMime);
      const probed = await probeMedia(storedBlob, isVideo);
      if (!probed.playable) {
        failedMsg = isVideo
          ? `当前浏览器无法解码「${file.name}」（常见为 H.265/HEVC 编码），建议改用 Edge 或转码为 H.264 MP4`
          : `无法解码图片「${file.name}」`;
        continue;
      }
      const id = makeWallpaperId('up');
      const title = file.name.replace(/\.[^.]+$/, '') || file.name;
      const meta: WallpaperMeta = {
        id,
        title,
        kind: isVideo ? 'video' : 'image',
        source: 'upload',
        mime: resolvedMime,
        size: storedBlob.size,
        width: probed.width,
        height: probed.height,
        accent: probed.accent,
        accentVer: WALLPAPER_ACCENT_VERSION,
        inRotation: true,
        addedAt: Date.now(),
      };
      await putWallpaper(meta, { blob: storedBlob, thumb: probed.thumb });
      lastId = id;
      count++;
    } catch (err) {
      failedMsg = `导入「${file.name}」失败：${describeImportError(err)}`;
    }
  }
  if (!count) {
    showStatus(failedMsg || '未检测到支持的视频或图片文件');
    return;
  }
  settings = await saveSettings({ bg: { mode: 'wallpaper', wallpaperId: lastId } });
  await syncWallpaperSummary(lastId, lastId);
  await renderLibrary();
  showStatus(failedMsg ? `已导入 ${count} 项（另有部分失败：${failedMsg}）` : `已导入 ${count} 项动态壁纸并应用`);
}

function hasSceneComposition(archive: PkgArchive | null, projectJson?: string): boolean {
  const declared = parseProjectJson(projectJson || '')?.file?.replace(/\\/g, '/').toLowerCase();
  return !!archive?.entries.some(entry => {
    const path = entry.path.replace(/\\/g, '/').toLowerCase();
    return path === 'scene.json' || path.endsWith('/scene.json') || (path === declared && path.endsWith('.json'));
  });
}

// Read one chunk at a time so Chromium can spill immutable blobs to disk and
// cancellation never waits for an entire large file to become an ArrayBuffer.
async function copyScenePackage(blob: Blob, signal?: AbortSignal): Promise<Blob> {
  const parts: Blob[] = [];
  const chunk = 4 * 1024 * 1024;
  for (let start = 0; start < blob.size; start += chunk) {
    signal?.throwIfAborted();
    parts.push(new Blob([await blob.slice(start, start + chunk).arrayBuffer()]));
  }
  signal?.throwIfAborted();
  return new Blob(parts, { type: 'application/octet-stream' });
}

async function importScannedItem(item: ScannedItem, activate: boolean, btn?: HTMLButtonElement): Promise<void> {
  if (btn) btn.disabled = true;
  try {
    let mediaBlob: Blob | null = null;
    let scenePkgBlob: Blob | undefined;
    let webPackage: WallpaperWebPackage | undefined;
    let kind: WallpaperKind = item.kind === 'video' ? 'video' : 'image';
    let mime = '';
    let width = 0;
    let height = 0;
    let usedPreviewFallback = false;
    let audioResponsive = false;
    const rawPreview = await item.loadPreview();

    if (item.kind === 'web') {
      if (!item.loadWebPackage) throw new Error('缺少网页壁纸的原始资源，请重新扫描目录');
      webPackage = await item.loadWebPackage();
      kind = 'web';
      mediaBlob = rawPreview;
      mime = rawPreview?.type || '';
    } else if (item.kind === 'scene') {
      const primary = await item.loadPrimary();
      if (primary && /\.pkg$/i.test(primary.name)) {
        showStatus(`正在解析 ${item.title} 的场景包…`);
        if (primary.blob.size > MAX_PKG_ENTRY_BYTES) {
          showStatus(`场景包为 ${formatBytes(primary.blob.size)}，超过当前 ${formatBytes(MAX_PKG_ENTRY_BYTES)} 的实时场景上限`);
          return;
        }
        const archive = await readScenePackageIndex(primary.blob);
        const project = parseProjectJson(item.projectJson || '');
        audioResponsive = project?.general?.supportsaudioprocessing === true;
        const useComposition = hasSceneComposition(archive, item.projectJson);
        const extracted = archive && !useComposition && !audioResponsive
          ? await extractSceneFromPkg(new Uint8Array(await primary.blob.arrayBuffer())) : null;
        if (extracted) {
          mediaBlob = extracted.blob;
          kind = extracted.kind;
          mime = extracted.mime;
          width = extracted.width;
          height = extracted.height;
        }
        if (useComposition) scenePkgBlob = await copyScenePackage(primary.blob);
      } else if (primary) {
        showStatus(`正在导入 ${item.title}…`);
        mediaBlob = primary.blob;
        kind = 'scene-image';
        mime = primary.blob.type || '';
      }
      if (!mediaBlob) {
        const preview = rawPreview;
        if (preview) {
          mediaBlob = preview;
          kind = 'scene-image';
          mime = preview.type || '';
          usedPreviewFallback = true;
        }
      }
    } else {
      showStatus(`正在导入 ${item.title}…`);
      const primary = await item.loadPrimary();
      if (primary) {
        mediaBlob = primary.blob;
        mime = primary.blob.type || (item.kind === 'video' ? 'video/mp4' : '');
      }
    }

    if (!mediaBlob && !scenePkgBlob && !webPackage) {
      showStatus(item.importNote || `未能从「${item.title}」提取可播放媒体`);
      return;
    }

    const isVideo = kind === 'video' || kind === 'scene-video';
    const sniffed = mediaBlob && !isVideo ? await sniffImageMime(mediaBlob) : null;
    const resolvedMime = sniffed
      ?? ((mime && mime !== 'application/octet-stream')
        ? mime
        : (mediaBlob?.type && mediaBlob.type !== 'application/octet-stream'
          ? mediaBlob.type
          : (isVideo ? 'video/mp4' : 'image/webp')));
    const storedBlob = mediaBlob ? await detachBlob(mediaBlob, resolvedMime) : undefined;
    const previewBlob = rawPreview && rawPreview !== mediaBlob
      ? await detachBlob(rawPreview, rawPreview.type || 'image/webp') : rawPreview ? storedBlob : undefined;
    const probed = storedBlob ? await probeMedia(storedBlob, isVideo, { skipThumb: !!previewBlob }) : { playable: false };
    if (!probed.playable && !scenePkgBlob && !webPackage) {
      showStatus(
        isVideo
          ? `当前浏览器无法解码「${item.title}」（常见为 H.265/HEVC 编码），建议改用 Edge 或转为 H.264 MP4`
          : `无法解码「${item.title}」的图像资源`,
      );
      return;
    }
    let thumb = probed.playable ? (previewBlob ?? probed.thumb) : undefined;
    const id = item.workshopId ? `we-${item.workshopId}` : makeWallpaperId('dir');
    const previous = library.find(w => w.id === id);
    const hasScenePkg = !!scenePkgBlob;
    if (previous?.kind === 'web' && !webPackage && (await getWallpaperMedia(id))?.webPackage) {
      showStatus('此目录缺少网页壁纸原作，已保留库中的完整作品');
      return;
    }
    if (previous?.hasScenePkg && !hasScenePkg && (await getWallpaperMedia(id))?.scenePkg?.size) {
      showStatus('此目录没有可替换的原场景，已保留库中的完整场景');
      return;
    }
    // A video inside a composition is a layer. Use its sampled frame only as the loading poster.
    let fallbackBlob = probed.playable ? storedBlob : undefined;
    if (hasScenePkg) kind = 'scene-image';
    if (webPackage) {
      fallbackBlob = await stillScenePoster(fallbackBlob).catch(() => undefined);
      thumb = await stillScenePoster(fallbackBlob, 480).catch(() => undefined);
    }
    if (item.kind === 'scene') {
      // Freeze the stage poster once on import; keep a separate thumbnail for the scrolling grid.
      if (kind === 'scene-image') fallbackBlob = await stillScenePoster(isVideo ? thumb : fallbackBlob).catch(() => undefined);
      thumb = await stillScenePoster(thumb ?? (kind === 'scene-image' ? fallbackBlob : undefined), 480).catch(() => undefined);
      if (!hasScenePkg && kind === 'scene-image' && !fallbackBlob) {
        showStatus(`「${item.title}」的原场景与静态封面均不可用`);
        return;
      }
    }
    const meta: WallpaperMeta = {
      id,
      title: item.title,
      kind,
      source: item.source,
      workshopId: item.workshopId,
      mime: fallbackBlob?.type || (webPackage ? 'text/html' : resolvedMime),
      size: (fallbackBlob?.size || 0) + (scenePkgBlob?.size || 0)
        + (webPackage ? Object.values(webPackage.files).reduce((sum, file) => sum + file.size, 0) : 0),
      width: width || probed.width,
      height: height || probed.height,
      accent: probed.accent ?? item.accent,
      accentVer: WALLPAPER_ACCENT_VERSION,
      hasScenePkg: hasScenePkg || undefined,
      previewOnly: (usedPreviewFallback && !hasScenePkg) || undefined,
      sceneSourceBytes: item.kind === 'scene' ? item.size : undefined,
      dependencyId: item.dependencyId,
      importNote: item.importNote,
      inRotation: previous?.inRotation ?? true,
      addedAt: previous?.addedAt ?? Date.now(),
    };
    await putWallpaper(meta, {
      blob: fallbackBlob,
      thumb,
      scenePkg: hasScenePkg ? scenePkgBlob : undefined,
      webPackage,
      projectJson: hasScenePkg || webPackage ? item.projectJson : undefined,
    });
    legacySceneThumbs.delete(id);
    if (activate) {
      settings = await saveSettings({ bg: { mode: 'wallpaper', wallpaperId: id } });
    }
    await syncWallpaperSummary(activate ? id : (settings.bg.wallpaperId || id), id);
    await renderLibrary();
    renderScanGrid();
    const kindHint = webPackage ? '（可点击「连接壁纸音频」，让原作频谱随声音变化）' : item.importNote ? `（${item.importNote}）` : kind === 'scene-video'
      ? '（已提取内嵌动态视频）'
      : hasScenePkg
        ? audioResponsive ? '（已导入完整场景，可点击「连接壁纸音频」启用音频响应）' : '（已导入完整场景）'
        : usedPreviewFallback
          ? '（未找到可运行的原场景，仅显示静态封面）'
          : resolvedMime === 'image/gif'
            ? '（已提取原生 GIF 动图）'
            : kind === 'scene-image'
              ? '（原场景未运行，仅显示静态底图）'
              : '';
    showStatus(`${activate ? '已应用' : '已加入壁纸库'}「${item.title}」${kindHint}`);
  } catch (err) {
    showStatus(`导入「${item.title}」失败：${describeImportError(err)}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function loadVisibleThumbs(entries: IntersectionObserverEntry[], observer: IntersectionObserver): void {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const el = entry.target as HTMLElement & { __loadThumb?: () => void };
    observer.unobserve(el);
    el.__loadThumb?.();
  }
}
const libraryThumbObserver = new IntersectionObserver(loadVisibleThumbs, { rootMargin: '200px' });
const scanThumbObserver = new IntersectionObserver(loadVisibleThumbs, { rootMargin: '200px' });

let activeThumbJobs = 0;
const thumbQueue: (() => void)[] = [];
function enqueueThumbJob(run: () => Promise<void>): void {
  const exec = () => {
    activeThumbJobs++;
    void run().finally(() => {
      activeThumbJobs--;
      thumbQueue.shift()?.();
    });
  };
  if (activeThumbJobs < 2) exec();
  else thumbQueue.push(exec);
}

function formatScanSummary(stats: ScanStats, items: ScannedItem[], inProgress: boolean): string {
  const parts: string[] = [];
  if (inProgress) {
    parts.push(`正在递归扫描「${stats.rootName}」`);
    parts.push(`已遍历 ${stats.dirsVisited} 个目录 / ${stats.filesVisited} 个文件`);
    parts.push(`发现 ${stats.found} 项`);
  } else {
    let vid = 0, scene = 0, web = 0, img = 0;
    for (const it of items) {
      if (it.kind === 'video') vid++;
      else if (it.kind === 'scene') scene++;
      else if (it.kind === 'web') web++;
      else img++;
    }
    const detail = [vid ? `视频 ${vid}` : '', scene ? `Scene ${scene}` : '', web ? `网页 ${web}` : '', img ? `图片 ${img}` : ''].filter(Boolean).join(' / ');
    parts.push(`目录「${stats.rootName}」`);
    parts.push(`已遍历 ${stats.dirsVisited} 个目录`);
    parts.push(detail ? `发现 ${items.length} 项（${detail}）` : `发现 ${items.length} 项`);
  }
  const skippedParts: string[] = [];
  if (stats.skippedWeb) skippedParts.push(`网页 ${stats.skippedWeb}`);
  if (stats.skippedApp) skippedParts.push(`应用 ${stats.skippedApp}`);
  if (stats.skippedInvalid) skippedParts.push(`无效 ${stats.skippedInvalid}`);
  if (skippedParts.length) parts.push(`已跳过：${skippedParts.join(' / ')}`);
  if (stats.aborted) parts.push('已手动停止');
  if (stats.hitLimit) parts.push('已达单次 5000 项上限');
  return parts.join(' | ');
}

function resetRepair(): void {
  repairAbort?.abort();
  repairAbort = null;
  repairProgress = '';
  repairNotes = [];
}

function matchedProjectSources(): { meta: WallpaperMeta; source: ScannedItem }[] {
  const sources = new Map<string, ScannedItem | null>();
  for (const source of scanned) {
    if (!source.workshopId || !(source.scenePackage || source.loadWebPackage)) continue;
    // A Workshop ID must identify exactly one source inside the selected directory.
    sources.set(source.workshopId, sources.has(source.workshopId) ? null : source);
  }
  return library.flatMap(meta => {
    const source = meta.workshopId && sources.get(meta.workshopId);
    return source && meta.source === 'steam-431960' ? [{ meta, source }] : [];
  });
}

async function restoreMissingProject(
  meta: WallpaperMeta,
  source: ScannedItem,
  signal: AbortSignal,
): Promise<'repaired' | 'kept' | 'media-only'> {
  if (!meta.workshopId || !source.projectJson) return 'kept';
  if (source.kind === 'web' && source.loadWebPackage) {
    if ((await getWallpaperMedia(meta.id))?.webPackage) return 'kept';
    signal.throwIfAborted();
    const files = await source.loadWebPackage(signal);
    signal.throwIfAborted();
    const changed = await repairWallpaperWeb(meta.id, meta.workshopId, files, source.projectJson, signal);
    if (changed) legacySceneThumbs.delete(meta.id);
    return changed ? 'repaired' : 'kept';
  }
  if (!source.scenePackage) return 'kept';
  if ((await getWallpaperMedia(meta.id))?.scenePkg?.size) return 'kept';
  signal.throwIfAborted();
  const primary = await source.loadPrimary();
  if (!primary?.blob?.size) throw new Error('原场景包读取失败，请重新扫描目录');
  if (primary.blob.size > MAX_PKG_ENTRY_BYTES) {
    throw new Error(`包大小 ${formatBytes(primary.blob.size)} 超过实时场景上限 ${formatBytes(MAX_PKG_ENTRY_BYTES)}`);
  }
  const archive = await readScenePackageIndex(primary.blob);
  if (!archive) throw new Error('原场景包索引无效');
  if (!hasSceneComposition(archive, source.projectJson)) return 'media-only';
  signal.throwIfAborted();
  const preview = await source.loadPreview();
  const still = await stillScenePoster(preview ?? undefined).catch(() => undefined);
  const poster = still ? await detachBlob(still, still.type) : undefined;
  const thumb = await stillScenePoster(poster, 480).catch(() => undefined);
  const pkg = await copyScenePackage(primary.blob, signal);
  const changed = await repairWallpaperScene(meta.id, meta.workshopId, pkg, source.projectJson, poster, thumb,
    { dependencyId: source.dependencyId, importNote: source.importNote }, signal);
  if (changed) legacySceneThumbs.delete(meta.id);
  return changed ? 'repaired' : 'kept';
}

async function repairScannedProjects(): Promise<void> {
  if (repairAbort || scanningActive) return;
  const matched = matchedProjectSources();
  if (!matched.length) return;
  const ac = new AbortController();
  repairAbort = ac;
  repairNotes = [];
  const changed: string[] = [];
  let kept = 0;
  let failed = 0;
  try {
    for (const { meta, source } of matched) {
      if (ac.signal.aborted) break;
      repairProgress = `正在检查 ${changed.length + kept + failed + 1}/${matched.length} · ${meta.title}`;
      renderScanMeta(lastScanStats, false);
      try {
        const result = await restoreMissingProject(meta, source, ac.signal);
        if (result === 'repaired') changed.push(meta.id);
        else kept++;
      } catch (err) {
        if (ac.signal.aborted) break;
        failed++;
        repairNotes.push(`${meta.title} · ${describeImportError(err)}`);
      }
    }
  } finally {
    if (repairAbort === ac) {
      repairProgress = `${ac.signal.aborted ? '已停止。' : ''}已修复 ${changed.length} 项，保留 ${kept} 项${failed ? `，失败 ${failed} 项，可重试` : ''}`;
      repairAbort = null;
    }
    if (changed.length) {
      const activeId = (await loadSettings()).bg.wallpaperId || '';
      const visible = playback?.id;
      await syncWallpaperSummary(activeId, visible && changed.includes(visible) ? visible : changed.includes(activeId) ? activeId : undefined);
      await renderLibrary();
    }
    renderScanMeta(lastScanStats, scanningActive);
  }
}

function renderScanMeta(stats: ScanStats | null, inProgress: boolean): void {
  if (!stats) {
    scanMetaEl.hidden = true;
    scanMetaEl.replaceChildren();
    return;
  }
  scanMetaEl.hidden = false;
  scanMetaEl.replaceChildren();
  const txt = document.createElement('span');
  txt.textContent = formatScanSummary(stats, scanned, inProgress);
  scanMetaEl.append(txt);
  const repairable = inProgress ? [] : matchedProjectSources();
  if (repairable.length) {
    const repair = document.createElement('button');
    repair.type = 'button';
    repair.className = 'btn small';
    repair.textContent = repairAbort ? '停止修复' : repairable.some(({ source }) => source.kind === 'web')
      ? '检查并修复已导入壁纸' : '检查并修复已导入场景';
    repair.onclick = () => {
      if (repairAbort) repairAbort.abort();
      else void repairScannedProjects().catch(err => showStatus(describeImportError(err)));
    };
    scanMetaEl.append(repair);
  }
  if (repairProgress) {
    const state = document.createElement('span');
    state.textContent = repairProgress;
    scanMetaEl.append(state);
    if (repairNotes.length) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '查看失败原因';
      details.append(summary);
      for (const note of repairNotes) {
        const line = document.createElement('div');
        line.textContent = note;
        details.append(line);
      }
      scanMetaEl.append(details);
    }
  }
  if (inProgress && scanAbort) {
    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'btn ghost-quiet small';
    stopBtn.textContent = '停止扫描';
    stopBtn.onclick = () => scanAbort?.abort();
    scanMetaEl.append(stopBtn);
  }
}

async function renderSavedDirs(): Promise<void> {
  savedDirs = await listScanDirs().catch(() => []);
  savedDirsEl.replaceChildren();
  if (!savedDirs.length) {
    savedDirsEl.hidden = true;
    return;
  }
  savedDirsEl.hidden = false;
  const lbl = document.createElement('span');
  lbl.className = 'saved-dirs-lbl';
  lbl.textContent = '已关联目录';
  savedDirsEl.append(lbl);

  for (const dir of savedDirs) {
    const chip = document.createElement('div');
    chip.className = 'dir-chip';
    const nameEl = document.createElement('span');
    nameEl.className = 'dir-chip-name';
    nameEl.textContent = dir.name;
    nameEl.title = dir.name;
    const cntEl = document.createElement('span');
    cntEl.className = 'dir-chip-cnt';
    cntEl.textContent = `${dir.lastCount} 项`;

    const rescanBtn = document.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.className = 'btn ghost-quiet small';
    rescanBtn.textContent = '重新扫描';
    rescanBtn.onclick = () => void rescanSavedDir(dir);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'dir-del';
    delBtn.title = `移除记录：${dir.name}`;
    delBtn.setAttribute('aria-label', `移除目录 ${dir.name}`);
    delBtn.textContent = '×';
    delBtn.onclick = async () => {
      await deleteScanDir(dir.id);
      await renderSavedDirs();
    };

    chip.append(nameEl, cntEl, rescanBtn, delBtn);
    savedDirsEl.append(chip);
  }
}

async function rescanSavedDir(dir: SavedScanDir): Promise<void> {
  const h = dir.handle as FileSystemDirectoryHandle & {
    queryPermission?: (opts: { mode: 'read' }) => Promise<'granted' | 'denied' | 'prompt'>;
    requestPermission?: (opts: { mode: 'read' }) => Promise<'granted' | 'denied' | 'prompt'>;
  };
  try {
    if (typeof h.queryPermission === 'function') {
      let perm = await h.queryPermission({ mode: 'read' });
      if (perm !== 'granted' && typeof h.requestPermission === 'function') {
        perm = await h.requestPermission({ mode: 'read' });
      }
      if (perm !== 'granted') {
        showStatus(`未获得「${dir.name}」读取权限，请重新授权`);
        return;
      }
    }
    await runDirectoryScan(dir.handle);
  } catch (err) {
    if ((err as DOMException)?.name !== 'AbortError') {
      showStatus(`无法重新读取「${dir.name}」，请通过上方按钮重新选择文件夹`);
    }
  }
}

async function runDirectoryScan(handle: FileSystemDirectoryHandle): Promise<void> {
  resetRepair();
  scanAbort?.abort();
  const ac = new AbortController();
  scanAbort = ac;
  scanningActive = true;
  scanLimit = SCAN_PAGE_SIZE;
  scanSection.hidden = false;
  clearScanGrid();
  scanMoreEl.hidden = true;
  scanCountEl.textContent = '扫描中…';
  showStatus(`正在递归扫描 ${handle.name}…`);

  try {
    const res = await scanDirectoryHandle(handle, {
      signal: ac.signal,
      onProgress: (st) => {
        if (scanAbort !== ac) return;
        lastScanStats = st;
        scanCountEl.textContent = `已发现 ${st.found} 项…`;
        renderScanMeta(st, true);
      },
    });
    if (scanAbort !== ac) return;
    scanned = res.items;
    lastScanStats = res.stats;
    scanningActive = false;
    await saveScanDir(handle.name, handle, res.items.length).catch(() => {});
    await renderSavedDirs();
    renderScanGrid();
    showStatus(
      scanned.length
        ? `递归扫描完成，共遍历 ${res.stats.dirsVisited} 个目录，发现 ${scanned.length} 个壁纸`
        : `已遍历 ${res.stats.dirsVisited} 个目录，未找到支持的视频、图片或 Steam project.json`,
    );
  } finally {
    if (scanAbort === ac) {
      scanningActive = false;
      scanAbort = null;
      renderScanMeta(lastScanStats, false);
    }
  }
}

function clearScanGrid(): void {
  scanThumbObserver.disconnect();
  scanGrid.replaceChildren();
  revokeUrls(scanObjectUrls);
}

async function loadScanThumbnail(item: ScannedItem): Promise<Blob | null> {
  const preview = await item.loadPreview();
  if (preview && (item.kind === 'scene' || item.kind === 'web')) return await stillScenePoster(preview, 480) ?? null;
  if (preview || item.kind !== 'video') return preview;
  const primary = await item.loadPrimary();
  if (!primary) return null;
  const probed = await probeMedia(primary.blob, true, { quickThumbOnly: true });
  return probed.thumb ?? null;
}

function renderScanGrid(): void {
  clearScanGrid();
  if (!scanned.length && !scanningActive) {
    if (!lastScanStats) {
      scanSection.hidden = true;
      return;
    }
    scanSection.hidden = false;
    scanCountEl.textContent = '0 项';
    renderScanMeta(lastScanStats, false);
    scanMoreEl.hidden = true;
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.style.gridColumn = '1 / -1';
    const strong = document.createElement('strong');
    strong.textContent = '未发现可用壁纸';
    const span = document.createElement('span');
    span.textContent = '该目录（含全部子目录）下没有支持的视频、图片或可解包的 Steam Wallpaper Engine 项目。';
    empty.append(strong, span);
    scanGrid.append(empty);
    return;
  }
  scanSection.hidden = false;
  renderScanMeta(lastScanStats, scanningActive);
  const q = scanSearch.value.trim().toLowerCase();
  const visible = scanned.filter((it) => {
    if (scanKindFilter !== 'all' && it.kind !== scanKindFilter) return false;
    if (q) {
      const hitTitle = it.title.toLowerCase().includes(q);
      const hitId = (it.workshopId ?? '').includes(q);
      const hitRel = (it.relPath ?? '').toLowerCase().includes(q);
      if (!hitTitle && !hitId && !hitRel) return false;
    }
    return true;
  });
  scanCountEl.textContent = `${visible.length} / ${scanned.length} 项`;

  const existingIds = new Set(library.map((w) => w.id));
  const scanKindLabel: Record<ScannedKind, string> = { video: '视频', scene: 'Scene', web: '网页', image: '图片' };
  const shown = visible.slice(0, scanLimit);

  for (const item of shown) {
    const alreadyId = item.workshopId ? `we-${item.workshopId}` : '';
    const imported = !!alreadyId && existingIds.has(alreadyId);

    const card = document.createElement('article');
    card.className = 'wcard';
    const thumb = document.createElement('div') as HTMLDivElement & { __loadThumb?: () => void };
    thumb.className = 'wthumb';
    const ph = document.createElement('div');
    ph.className = 'wthumb-empty';
    ph.textContent = scanKindLabel[item.kind];
    thumb.append(ph);

    const paintPreview = (blob: Blob | null) => {
      if (!blob || !ph.isConnected) return;
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = trackUrl(blob, scanObjectUrls);
      ph.replaceWith(img);
    };

    thumb.__loadThumb = () => enqueueThumbJob(async () => {
      if (!thumb.isConnected) return;
      let preview = scanThumbCache.get(item);
      if (!preview) {
        preview = loadScanThumbnail(item).catch(() => null);
        scanThumbCache.set(item, preview);
      }
      paintPreview(await preview);
    });
    scanThumbObserver.observe(thumb);

    const badge = document.createElement('span');
    badge.className = 'wbadge';
    const presetCover = item.kind === 'scene' && !!item.dependencyId && !item.scenePackage;
    badge.textContent = presetCover ? '仅静态封面' : item.kind === 'web' && item.dependencyId ? '网页预设' : item.dependencyId ? 'Scene 预设' : scanKindLabel[item.kind];
    thumb.append(badge);

    if (item.size > 0) {
      const sz = document.createElement('span');
      sz.className = 'wsize';
      sz.textContent = formatBytes(item.size);
      thumb.append(sz);
    }

    const body = document.createElement('div');
    body.className = 'wbody';
    const titleRow = document.createElement('div');
    titleRow.className = 'wtitle-row';
    const h3 = document.createElement('h3');
    h3.className = 'wtitle';
    h3.textContent = item.title;
    h3.title = item.relPath ? `${item.title} (${item.relPath})` : item.title;
    titleRow.append(h3);

    const foot = document.createElement('div');
    foot.className = 'wfoot';
    const meta = document.createElement('span');
    meta.className = 'wmeta';
    const metaLabel = item.workshopId ? `WE #${item.workshopId}` : (item.relPath || '根目录');
    meta.textContent = item.importNote ?? metaLabel;
    meta.title = item.importNote ? `${metaLabel} · ${item.importNote}` : metaLabel;

    const acts = document.createElement('div');
    acts.className = 'wacts';
    acts.style.opacity = '1';

    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.className = imported ? 'btn small' : 'btn small primary';
    useBtn.textContent = presetCover ? '使用静态封面' : imported ? '应用' : '导入并使用';
    useBtn.onclick = () => void (imported && !presetCover ? activateWallpaper(alreadyId) : importScannedItem(item, true, useBtn));

    acts.append(useBtn);
    if (imported) {
      const reimportBtn = document.createElement('button');
      reimportBtn.type = 'button';
      reimportBtn.className = 'btn ghost-quiet small';
      reimportBtn.textContent = '重导';
      reimportBtn.title = '重新从磁盘提取并覆盖旧缓存（如修复动图/高清图）';
      reimportBtn.onclick = () => void importScannedItem(item, true, reimportBtn);
      acts.append(reimportBtn);
    } else {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn small';
      addBtn.textContent = '仅加入';
      addBtn.onclick = () => void importScannedItem(item, false, addBtn);
      acts.append(addBtn);
    }

    foot.append(meta, acts);
    body.append(titleRow, foot);
    card.append(thumb, body);
    scanGrid.append(card);
  }

  scanMoreEl.replaceChildren();
  const remaining = visible.length - shown.length;
  if (remaining > 0) {
    scanMoreEl.hidden = false;
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'btn small';
    moreBtn.textContent = `加载更多（剩余 ${remaining} 项）`;
    moreBtn.onclick = () => { scanLimit += SCAN_PAGE_SIZE; renderScanGrid(); };
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'btn ghost-quiet small';
    allBtn.textContent = `展开全部（${visible.length} 项）`;
    allBtn.onclick = () => { scanLimit = visible.length; renderScanGrid(); };
    scanMoreEl.append(moreBtn, allBtn);
  } else {
    scanMoreEl.hidden = true;
  }
}

function wireEvents(): void {
  wireWallpaperAudio($<HTMLButtonElement>('wallpaperAudioBtn'), showStatus);
  uploadBtn.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const files = fileInput.files;
    if (files?.length) void importLocalFiles(files);
    fileInput.value = '';
  };

  scanBtn.onclick = async () => {
    const picker = (window as Window & { showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker({ mode: 'read' });
        await runDirectoryScan(handle);
      } catch (err) {
        if ((err as DOMException)?.name !== 'AbortError') showStatus('目录读取失败，请重试');
      }
      return;
    }
    dirInput.click();
  };

  dirInput.onchange = async () => {
    const files = dirInput.files;
    if (!files?.length) return;
    resetRepair();
    scanAbort?.abort();
    const ac = new AbortController();
    scanAbort = ac;
    scanningActive = true;
    scanLimit = SCAN_PAGE_SIZE;
    scanSection.hidden = false;
    clearScanGrid();
    scanMoreEl.hidden = true;
    showStatus('正在递归扫描文件夹…');
    try {
      const res = await scanFileList(files, {
        signal: ac.signal,
        onProgress: (st) => {
          if (scanAbort !== ac) return;
          lastScanStats = st;
          scanCountEl.textContent = `已发现 ${st.found} 项…`;
          renderScanMeta(st, true);
        },
      });
      if (scanAbort !== ac) return;
      scanned = res.items;
      lastScanStats = res.stats;
      scanningActive = false;
      dirInput.value = '';
      renderScanGrid();
      showStatus(
        scanned.length
          ? `递归扫描完成，共遍历 ${res.stats.dirsVisited} 个目录，发现 ${scanned.length} 个壁纸`
          : `已遍历 ${res.stats.dirsVisited} 个目录，未找到支持的视频、图片或 Steam project.json`,
      );
    } finally {
      if (scanAbort === ac) {
        scanningActive = false;
        scanAbort = null;
        renderScanMeta(lastScanStats, false);
      }
    }
  };

  copyPathBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(steamPath.textContent || '');
      showStatus('已复制 Steam 431960 默认路径，可在选择文件夹窗口直接粘贴');
    } catch {
      showStatus('复制失败，请手动选中路径复制');
    }
  };

  urlToggleBtn.onclick = () => {
    urlBox.hidden = !urlBox.hidden;
    if (!urlBox.hidden) urlInput.focus();
  };
  urlCancelBtn.onclick = () => { urlBox.hidden = true; urlInput.value = ''; urlTitle.value = ''; };
  urlSaveBtn.onclick = async () => {
    const safe = isSafeHttpsMediaUrl(urlInput.value);
    if (!safe) { showStatus('请输入有效的 HTTPS 视频或图片直链'); return; }
    const isVideo = /\.(?:mp4|webm|m4v|mov|ogv)(?:[?#]|$)/i.test(safe);
    const id = makeWallpaperId('url');
    const title = urlTitle.value.trim() || new URL(safe).pathname.split('/').pop() || '网络动态壁纸';
    const meta: WallpaperMeta = {
      id,
      title,
      kind: 'url',
      source: 'url',
      url: safe,
      mime: isVideo ? 'video/mp4' : 'image/webp',
      size: 0,
      inRotation: true,
      addedAt: Date.now(),
    };
    await putWallpaper(meta, {});
    urlBox.hidden = true;
    urlInput.value = '';
    urlTitle.value = '';
    await activateWallpaper(id);
  };

  if (themeToggleBtn) {
    themeToggleBtn.onclick = async () => {
      const dark = document.documentElement.dataset.theme === 'dark';
      settings = await saveSettings({ theme: dark ? 'light' : 'dark' });
      applyTheme();
    };
  }

  modeToggleBtn.onclick = async () => {
    if (settings.bg.mode === 'wallpaper') {
      settings = await saveSettings({ bg: { mode: 'off' } });
      showStatus('已暂停动态壁纸背景');
    } else if (!library.length) {
      showStatus('请先导入至少一张动态壁纸');
      return;
    } else {
      const id = settings.bg.wallpaperId || library[0].id;
      settings = await saveSettings({ bg: { mode: 'wallpaper', wallpaperId: id } });
      await syncWallpaperSummary(id);
      showStatus('已启用动态壁纸背景');
    }
    await renderLibrary();
  };

  scanFilterEl.replaceChildren(
    makeSeg<'all' | ScannedKind>(
      [['all', '全部'], ['video', '视频'], ['scene', 'Scene'], ['web', '网页'], ['image', '图片']],
      'all',
      '筛选扫描类型',
      (v) => { scanKindFilter = v; scanLimit = SCAN_PAGE_SIZE; renderScanGrid(); },
    ),
  );
  scanSearch.oninput = () => { scanLimit = SCAN_PAGE_SIZE; renderScanGrid(); };
  scanClearBtn.onclick = () => {
    resetRepair();
    scanAbort?.abort();
    scanAbort = null;
    scanningActive = false;
    scanned = [];
    lastScanStats = null;
    clearScanGrid();
    scanSection.hidden = true;
    scanMoreEl.hidden = true;
  };

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    const files = e.dataTransfer?.files;
    if (files?.length) void importLocalFiles(files);
  });

  const markStageReady = () => {
    stageReady = true;
    syncStage();
  };
  const trackPointer = trackWallpaperPointer(stageFrame, location.origin);
  stageFrame.addEventListener('load', markStageReady);
  try {
    if (stageFrame.contentDocument?.readyState === 'complete') stageReady = true;
  } catch { /* ignore */ }

  window.addEventListener('message', (event: MessageEvent<StageToParentMessage>) => {
    if (event.origin !== location.origin || event.source !== stageFrame.contentWindow) return;
    if (event.data?.margin === 'wp-state') {
      const previousId = playback?.id;
      playback = event.data;
      trackPointer(playback);
      for (const id of new Set([previousId, playback.id])) {
        if (!id) continue;
        const item = library.find(w => w.id === id);
        const badge = libGrid.querySelector(`.wcard[data-id="${CSS.escape(id)}"] .wbadge`);
        if (item && badge) badge.textContent = badgeLabelOf(item);
      }
    }
    if (event.data?.margin === 'wp-ready') {
      markStageReady();
    } else if (event.data?.margin === 'wp-accent') {
      const active = library.find((w) => w.id === (settings.bg.wallpaperId || library[0]?.id));
      if (active) {
        active.accent = event.data.colors;
        active.accentVer = WALLPAPER_ACCENT_VERSION;
        const dot = libGrid.querySelector(`.wcard[data-id="${CSS.escape(active.id)}"] .wdot`) as HTMLElement | null;
        if (dot) { dot.style.background = event.data.colors[0]; dot.title = `壁纸主色 ${event.data.colors[0]}`; }
        applyTheme();
      }
    } else if (event.data?.margin === 'wp-state' && event.data.reason === 'unsupported-web-browser') {
      showStatus('当前浏览器版本仅支持此作品的静态封面，可在 Edge 或 Chrome 中运行网页壁纸');
    } else if (event.data?.margin === 'wp-state' && event.data.sceneFallback && event.data.kind === 'web') {
      const detail = event.data.reason === 'static-preview' ? '网页壁纸加载失败' : event.data.reason;
      showStatus(`「${event.data.title || '当前壁纸'}」${detail || '网页壁纸加载失败'}，当前显示静态封面`);
    } else if (event.data?.margin === 'wp-state' && event.data.sceneFallback) {
      showStatus(`「${event.data.title || '当前壁纸'}」原场景未运行，当前仅显示静态封面`);
    } else if (event.data?.margin === 'wp-state' && event.data.status === 'error') {
      const who = event.data.title ? `「${event.data.title}」` : '当前壁纸';
      showStatus(`无法播放${who}：${event.data.reason || '文件读取或视频解码失败，请删除后重新导入'}`);
    } else if (event.data?.margin === 'wp-state' && event.data.status === 'paused' && event.data.reason === 'autoplay') {
      const wake = () => stageFrame.contentWindow?.postMessage({ margin: 'wp-wake' }, location.origin);
      window.addEventListener('pointerdown', wake, { passive: true, once: true });
      window.addEventListener('keydown', wake, { passive: true, once: true });
    }
  });

  document.addEventListener('visibilitychange', () => syncStage());
  mediaMediaQuery.addEventListener('change', () => applyTheme());
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    trackPointer();
    revokeUrls(libObjectUrls);
    revokeUrls(scanObjectUrls);
  });
}

async function boot(): Promise<void> {
  wireEvents();
  settings = await loadSettings();
  renderControls();
  await Promise.all([renderLibrary(), renderSavedDirs()]);
  onSettingsChange((next) => {
    settings = next;
    applyTheme();
    renderControls();
    void renderStats();
    syncStage();
  });
}

void boot();
