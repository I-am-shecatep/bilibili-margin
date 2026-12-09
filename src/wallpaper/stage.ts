/**
 * Wallpaper rendering stage (wallpaper-stage.html entry): injected as an iframe into Bilibili pages by the content script,
 * and also embedded by the wallpaper-library manager page as a live preview. Renders video/image wallpapers with per-slot cross-fading; web/scene
 * wallpapers load progressively through a sandbox iframe (poster first, degraded display until WebGL is ready); posts messages only to
 * allowlist-validated parent origins, and handles rotation scheduling, a playback watchdog, background pausing, and live accent-color publishing while playing.
 */
import { stillScenePoster } from './scene-poster';
import {
  BG_WALLPAPER_REV_KEY,
  WALLPAPER_ACCENT_VERSION,
  WALLPAPER_CHANNEL,
  WALLPAPER_AUDIO_CHANNEL,
  WALLPAPER_ROTATE_MS,
  clampWallpaperBlur,
  clampWallpaperRate,
  isAllowedStageParentOrigin,
  isSafeHttpsMediaUrl,
  type ParentToStageMessage,
  type StageConfig,
  type StageToParentMessage,
  type WallpaperMeta,
  type WallpaperWebPackage,
} from '../shared/wallpaper';
import { parseProjectJson } from './we-scanner';
import { extractAccentFromMedia } from './accent';
import { getWallpaperMedia, getWallpaperMeta, listWallpapers, publishWallpaperAccent, updateWallpaperMeta } from './db';

const stage = document.getElementById('stage')!;
const extOrigin = location.origin;

function detectParentOrigin(): string | null {
  if (!document.referrer) return null;
  try {
    const o = new URL(document.referrer).origin;
    return isAllowedStageParentOrigin(o, extOrigin) ? o : null;
  } catch {
    return null;
  }
}

let parentOrigin = detectParentOrigin();

function postToParent(msg: StageToParentMessage): void {
  if (window.parent === window || !parentOrigin) return;
  try { window.parent.postMessage(msg, parentOrigin); }
  catch { /* ignore */ }
}

interface ActiveSlot {
  el: HTMLDivElement;
  media: HTMLVideoElement | HTMLImageElement | HTMLIFrameElement;
  objectUrl: string | null;
  meta: WallpaperMeta;
  events: AbortController;
  timers: number[];
  poster?: HTMLImageElement;
}

interface SceneSandbox {
  frame: HTMLIFrameElement;
  slot: ActiveSlot;
  fx: HTMLDivElement;
  updateLoadTimeout?: (paused: boolean) => void;
  booted: boolean;
  run: number;
}

let sandbox: SceneSandbox | null = null;
let current: ActiveSlot | null = null;
let pending: ActiveSlot | null = null;
let loadingId = '';
let loadRequest = 0;
let renderRun = 0;
let pageHidden = false;
let autoplayBlocked = false;
let watchdogTimer = 0;
let config: StageConfig = {
  wallpaperId: '',
  blur: 0,
  fit: 'cover',
  rate: 1,
  rotate: 'off',
  paused: false,
  reducedMotion: false,
};
let visitPickedId = '';
let rotateTimer = 0;
const playingInFlight = new WeakSet<HTMLVideoElement>();
const retiringSlots = new Set<() => void>();
let lastError: Extract<StageToParentMessage, { margin: 'wp-state' }> | undefined;
// Preserve a pending replacement across overlapping asynchronous target lookups.
const replacedMedia = new Set<string>();
let reloadRequested = false;

function shouldPauseNow(): boolean {
  return config.paused || config.reducedMotion || document.hidden;
}

function sceneTargetFps(): number {
  const target = Math.max(20, Math.min(60, Math.round(45 * clampWallpaperRate(config.rate))));
  return Math.min(target, config.fpsCap ?? target);
}

function readFpsCap(fps: unknown): number | undefined {
  return typeof fps === 'number' && Number.isFinite(fps) && fps > 0
    ? Math.max(1, Math.min(60, Math.round(fps))) : undefined;
}

function sandboxControls() {
  return { fit: config.fit, paused: shouldPauseNow(), fps: sceneTargetFps(), blur: config.blur };
}

function syncSandboxSlot(scene = sandbox, paused = shouldPauseNow()): void {
  scene?.updateLoadTimeout?.(paused);
  if (!scene?.run) return;
  try {
    scene.frame.contentWindow?.postMessage({
      margin: 'wwgl-ctrl',
      run: scene.run,
      ...sandboxControls(),
      paused,
    }, '*');
  } catch { /* ignore */ }
}

function reportState(meta: WallpaperMeta): void {
  const sceneFallback = current?.el.dataset.sceneState === 'preview';
  const loadingScene = current?.el.dataset.sceneState === 'poster';
  const paused = sceneFallback || loadingScene || shouldPauseNow() || autoplayBlocked;
  const reason = config.reducedMotion
    ? 'reduced-motion'
    : autoplayBlocked
      ? 'autoplay'
      : config.paused || document.hidden
        ? 'paused'
        : undefined;
  postToParent({
    margin: 'wp-state',
    status: paused ? 'paused' : 'playing',
    id: meta.id,
    title: meta.title,
    kind: meta.kind,
    sceneFallback,
    nativeScene: current?.el.dataset.sceneState === 'webgl',
    reason: sceneFallback ? (current?.el.dataset.sceneReason || 'static-preview') : loadingScene ? 'loading-scene' : reason,
  });
}

function stopWatchdog(): void {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = 0;
  }
}

function syncWatchdog(): void {
  const activeVideo = current?.media instanceof HTMLVideoElement ? current.media : null;
  if (!activeVideo || shouldPauseNow()) {
    stopWatchdog();
    return;
  }
  if (watchdogTimer) return;
  watchdogTimer = window.setInterval(() => {
    const v = current?.media instanceof HTMLVideoElement ? current.media : null;
    if (!v || shouldPauseNow()) { stopWatchdog(); return; }
    if (v.ended) {
      try { v.currentTime = 0; } catch { /* ignore */ }
      ensureVideoPlaying(v, current?.meta);
    } else if (v.paused && v.readyState >= 2) {
      ensureVideoPlaying(v, current?.meta);
    }
  }, 1800);
}

function ensureVideoPlaying(video: HTMLVideoElement, meta?: WallpaperMeta): void {
  if (shouldPauseNow()) {
    if (!video.paused) video.pause();
    return;
  }
  video.muted = true;
  video.defaultMuted = true;
  const rate = clampWallpaperRate(config.rate);
  if (video.playbackRate !== rate) video.playbackRate = rate;
  if (!video.paused && !video.ended) {
    if (autoplayBlocked) {
      autoplayBlocked = false;
      if (meta) reportState(meta);
    }
    return;
  }
  if (playingInFlight.has(video)) return;
  playingInFlight.add(video);
  const p = video.play();
  if (!p) {
    playingInFlight.delete(video);
    return;
  }
  p.then(() => {
    playingInFlight.delete(video);
    if (autoplayBlocked && current?.media === video) {
      autoplayBlocked = false;
      if (meta) reportState(meta);
    }
  }).catch((err: unknown) => {
    playingInFlight.delete(video);
    if (current?.media !== video && pending?.media !== video) return;
    const name = (err as DOMException)?.name || '';
    if (name === 'NotAllowedError') {
      autoplayBlocked = true;
      if (meta) reportState(meta);
    }
  });
}

function syncPlayback(video: HTMLVideoElement, meta?: WallpaperMeta): void {
  if (shouldPauseNow()) {
    if (!video.paused) video.pause();
    stopWatchdog();
    return;
  }
  ensureVideoPlaying(video, meta);
  syncWatchdog();
}

function applyOptics(): void {
  const blur = clampWallpaperBlur(config.blur);
  const rate = clampWallpaperRate(config.rate);
  const scale = config.fit === 'cover' && blur > 0 ? (1 + blur * 0.005).toFixed(4) : '1';
  stage.style.setProperty('--wp-blur', `${blur}px`);
  stage.style.setProperty('--wp-scale', scale);
  stage.style.setProperty('--wp-fit', config.fit);
  if (current?.media instanceof HTMLVideoElement) {
    if (current.media.playbackRate !== rate) current.media.playbackRate = rate;
  }
  syncStagePlayback();
}

function syncStagePlayback(): void {
  stage.dataset.paused = String(shouldPauseNow());
  stage.dataset.reducedMotion = String(config.reducedMotion);
  if (current?.media instanceof HTMLVideoElement) syncPlayback(current.media, current.meta);
  else stopWatchdog();
  if (pending?.media instanceof HTMLVideoElement) syncPlayback(pending.media, pending.meta);
  syncSandboxSlot();
}

function stopSlotTimers(slot: ActiveSlot): void {
  for (const t of slot.timers) clearTimeout(t);
  slot.timers.length = 0;
}

function revokeSlotUrl(slot: ActiveSlot): void {
  if (!slot.objectUrl) return;
  URL.revokeObjectURL(slot.objectUrl);
  slot.objectUrl = null;
}

function removePoster(slot: ActiveSlot): void {
  if (!slot.poster) return;
  slot.poster.remove();
  slot.poster = undefined;
  revokeSlotUrl(slot);
}

function disposeFrame(frame: HTMLIFrameElement): void {
  try { frame.contentWindow?.postMessage({ margin: 'wwgl-dispose' }, '*'); } catch { /* ignore */ }
  frame.remove();
}

function disposeSlot(slot: ActiveSlot | null, delayMs = 0): void {
  if (!slot) return;
  slot.events.abort();
  stopSlotTimers(slot);
  if (sandbox?.slot === slot) {
    if (delayMs) syncSandboxSlot(sandbox, true);
    sandbox = null;
  }
  let delayTimer = 0;
  const cleanup = () => {
    clearTimeout(delayTimer);
    retiringSlots.delete(cleanup);
    if (slot.media instanceof HTMLVideoElement) {
      slot.media.pause();
      slot.media.removeAttribute('src');
      slot.media.load();
    } else if (slot.media instanceof HTMLIFrameElement) {
      disposeFrame(slot.media);
    }
    revokeSlotUrl(slot);
    slot.el.remove();
  };
  if (delayMs > 0) {
    slot.el.classList.remove('on');
    retiringSlots.add(cleanup);
    delayTimer = window.setTimeout(cleanup, delayMs);
  } else {
    cleanup();
  }
}

function clearStageSlots(): void {
  stopWatchdog();
  disposeSlot(pending);
  pending = null;
  loadingId = '';
  if (sandbox && sandbox.slot !== current) disposeSlot(sandbox.slot);
  disposeSlot(current);
  current = null;
  for (const cleanup of retiringSlots) cleanup();
}

function failWallpaper(meta: WallpaperMeta, reason: string): void {
  clearStageSlots();
  lastError = { margin: 'wp-state', status: 'error', id: meta.id, title: meta.title, kind: meta.kind, reason };
  postToParent(lastError);
}

async function resolveTargetMeta(preferNext = false): Promise<WallpaperMeta | null> {
  if (!preferNext && config.rotate !== 'visit' && config.wallpaperId) {
    const exact = await getWallpaperMeta(config.wallpaperId).catch(() => null);
    if (exact) return exact;
  }
  const all = await listWallpapers().catch(() => [] as WallpaperMeta[]);
  if (!all.length) return null;

  if (preferNext) {
    const pool = all.filter((w) => w.inRotation);
    const list = pool.length ? pool : all;
    const candidates = list.length > 1 ? list.filter((w) => w.id !== current?.meta.id) : list;
    return candidates[Math.floor(Math.random() * candidates.length)] ?? list[0];
  }

  if (config.rotate === 'visit') {
    const pool = all.filter((w) => w.inRotation);
    const list = pool.length ? pool : all;
    if (!visitPickedId || !list.some((w) => w.id === visitPickedId)) {
      visitPickedId = list[Math.floor(Math.random() * list.length)].id;
    }
    return list.find((w) => w.id === visitPickedId) ?? list[0];
  }

  return all[0];
}

function scheduleRotation(): void {
  clearInterval(rotateTimer);
  rotateTimer = 0;
  if (config.rotate === 'off' || config.rotate === 'visit') return;
  const ms = WALLPAPER_ROTATE_MS[config.rotate];
  if (!ms) return;
  rotateTimer = window.setInterval(() => {
    if (shouldPauseNow()) return;
    void loadWallpaper(true);
  }, ms);
}

async function maybeSampleAndPublishAccent(meta: WallpaperMeta, source: CanvasImageSource, allowRetry = true): Promise<void> {
  if (meta.accent && meta.accentVer === WALLPAPER_ACCENT_VERSION) {
    postToParent({ margin: 'wp-accent', colors: meta.accent });
    void publishWallpaperAccent(meta.accent).catch(() => {});
    return;
  }
  const sampled = extractAccentFromMedia(source);
  if (!sampled) {
    if (allowRetry && source instanceof HTMLVideoElement) {
      const vWithRvfc = source as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
      const retry = () => {
        if (current?.media === source) void maybeSampleAndPublishAccent(meta, source, false);
      };
      if (typeof vWithRvfc.requestVideoFrameCallback === 'function') {
        vWithRvfc.requestVideoFrameCallback(retry);
      } else {
        source.addEventListener('timeupdate', retry, { once: true });
      }
    } else if (meta.accent) {
      postToParent({ margin: 'wp-accent', colors: meta.accent });
      void publishWallpaperAccent(meta.accent).catch(() => {});
    }
    return;
  }
  meta.accent = sampled;
  meta.accentVer = WALLPAPER_ACCENT_VERSION;
  postToParent({ margin: 'wp-accent', colors: sampled });
  void updateWallpaperMeta(meta.id, { accent: sampled, accentVer: WALLPAPER_ACCENT_VERSION }).catch(() => {});
  void publishWallpaperAccent(sampled).catch(() => {});
}

function createSlotElements(meta: WallpaperMeta) {
  const el = document.createElement('div');
  el.className = 'slot';
  el.dataset.wpId = meta.id;
  const fx = document.createElement('div');
  fx.className = 'slot-fx';
  el.append(fx);
  return { el, fx };
}

function loadSandboxWallpaper(
  run: number, meta: WallpaperMeta, source: Blob | WallpaperWebPackage, posterBlob?: Blob, projectJson?: string,
): void {
  const web = meta.kind === 'web';
  // Web projects own document-level state. A fresh isolated document also prevents a Scene from reusing a Web host.
  if (sandbox && (web || sandbox.slot.meta.kind === 'web')) {
    if (sandbox.slot === current) {
      syncSandboxSlot(sandbox, true);
      sandbox.slot.events.abort();
      sandbox = null;
    } else {
      disposeSlot(sandbox.slot);
    }
  }
  const warm = sandbox !== null;
  if (!sandbox) {
    const { el, fx } = createSlotElements(meta);
    const frame = document.createElement('iframe');
    frame.className = 'scene-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    if (web) frame.setAttribute('sandbox', 'allow-scripts');
    const page = web ? 'wallpaper-visualizer.html' : 'wallpaper-sandbox.html';
    frame.src = chrome.runtime?.getURL?.(page) || page;
    const slot: ActiveSlot = { el, media: frame, objectUrl: null, meta, events: new AbortController(), timers: [] };
    sandbox = { frame, slot, fx, booted: false, run: 0 };
    fx.append(frame);
    stage.append(el);
  }
  // Keep the browsing context connected across Scene switches, including on older Chromium.
  const scene = sandbox;
  const { slot, frame, fx } = scene;
  slot.events.abort();
  stopSlotTimers(slot);
  slot.events = new AbortController();
  const { signal } = slot.events;
  let payload: { pkgBuffer: ArrayBuffer } | { webPackage: WallpaperWebPackage } | null =
    source instanceof Blob ? null : { webPackage: source };
  let poster: HTMLImageElement | null = null;
  let posterLoading = false;
  let posterFailed = false;
  let ready = false;
  let failed = false;
  let failureMessage = '';

  const project = parseProjectJson(projectJson || '');
  if (project?.general?.supportsaudioprocessing !== false && typeof BroadcastChannel !== 'undefined') {
    const audio = new BroadcastChannel(WALLPAPER_AUDIO_CHANNEL);
    audio.onmessage = ({ data }) => {
      if (!ready || shouldPauseNow()) return;
      frame.contentWindow?.postMessage({ margin: 'wwgl-audio', run, bands: data }, '*');
    };
    signal.addEventListener('abort', () => audio.close(), { once: true });
  }
  const active = () => !signal.aborted && run === renderRun && sandbox === scene;
  const present = () => {
    if (current !== slot) {
      const prev = current;
      current = slot;
      disposeSlot(prev, 460);
    }
    slot.meta = meta;
    slot.el.dataset.wpId = meta.id;
    slot.el.classList.add('on');
    stopWatchdog();
  };
  const finishFallback = (img: HTMLImageElement) => {
    disposeFrame(frame);
    sandbox = null;
    slot.media = img;
    slot.el.dataset.sceneState = 'preview';
    if (web && failureMessage) slot.el.dataset.sceneReason = failureMessage;
    delete slot.el.dataset.webglReady;
    loadingId = '';
    present();
    slot.events.abort();
    void maybeSampleAndPublishAccent(meta, img);
    reportState(meta);
  };
  const failWithoutPoster = () => {
    failWallpaper(meta, failureMessage || '场景与底图加载失败');
  };
  const fallback = () => {
    if (!active() || failed) return;
    failed = true;
    stopSlotTimers(slot);
    payload = null;
    if (poster) finishFallback(poster);
    else if (!posterBlob?.size || posterFailed) failWithoutPoster();
    else if (!posterLoading) loadPoster();
  };
  const sendLoad = () => {
    if (!active() || failed || !payload || !scene.booted || (warm && posterLoading)) return;
    const resource = payload;
    payload = null;
    try {
      frame.contentWindow!.postMessage({
        margin: 'wwgl-load', run, id: meta.id, ...resource,
        project, ...sandboxControls(),
      }, '*', 'pkgBuffer' in resource ? [resource.pkgBuffer] : []);
      scene.run = run;
    } catch { fallback(); }
  };
  function loadPoster(): void {
    if (!posterBlob?.size) return;
    posterLoading = true;
    const img = document.createElement('img');
    img.className = 'scene-poster';
    img.alt = '';
    img.decoding = 'async';
    img.style.visibility = 'hidden';
    const url = URL.createObjectURL(posterBlob);
    const releaseStaged = () => { img.remove(); URL.revokeObjectURL(url); };
    signal.addEventListener('abort', releaseStaged, { once: true });
    img.addEventListener('error', () => {
      signal.removeEventListener('abort', releaseStaged);
      releaseStaged();
      if (!active()) return;
      posterLoading = false;
      posterFailed = true;
      if (failed) failWithoutPoster();
      else sendLoad();
    }, { once: true, signal });
    img.addEventListener('load', () => {
      if (!active()) return;
      posterLoading = false;
      signal.removeEventListener('abort', releaseStaged);
      if (ready && !failed) {
        releaseStaged();
        return;
      }
      removePoster(slot);
      poster = slot.poster = img;
      slot.objectUrl = url;
      img.style.visibility = '';
      if (failed) {
        finishFallback(img);
        return;
      }
      slot.el.dataset.sceneState = 'poster';
      delete slot.el.dataset.webglReady;
      frame.classList.remove('ready');
      present();
      if (meta.accent) postToParent({ margin: 'wp-accent', colors: meta.accent });
      reportState(meta);
      sendLoad();
    }, { once: true, signal });
    fx.prepend(img);
    img.src = url;
  }

  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== frame.contentWindow) return;
    const data = ev.data as { margin?: string; run?: number; message?: unknown } | null;
    if (data?.margin === 'wwgl-boot') {
      scene.booted = true;
      sendLoad();
      return;
    }
    if (!active() || failed || data?.run !== run) return;
    if (data.margin === 'wwgl-error') {
      if (typeof data.message === 'string') failureMessage = data.message.slice(0, 250);
      fallback();
    } else if (data.margin === 'wwgl-ready' && !ready) {
      ready = true;
      stopSlotTimers(slot);
      loadingId = '';
      slot.el.dataset.sceneState = web ? 'web' : 'webgl';
      if (!web) slot.el.dataset.webglReady = 'true';
      frame.classList.add('ready');
      present();
      syncSandboxSlot(scene);
      if (meta.accent) {
        postToParent({ margin: 'wp-accent', colors: meta.accent });
        void publishWallpaperAccent(meta.accent).catch(() => {});
      }
      reportState(meta);
      slot.timers.push(window.setTimeout(() => {
        removePoster(slot);
        poster = null;
      }, 380));
    }
  }, { signal });
  frame.addEventListener('error', fallback, { once: true, signal });
  // Background tabs can suspend the sandbox's first animation frame indefinitely.
  let loadTimer = 0;
  const clearLoadTimer = () => { clearTimeout(loadTimer); loadTimer = 0; };
  signal.addEventListener('abort', clearLoadTimer, { once: true });
  scene.updateLoadTimeout = paused => {
    if (paused || ready || failed) clearLoadTimer();
    else if (!loadTimer) loadTimer = window.setTimeout(fallback, 60_000);
  };
  scene.updateLoadTimeout(shouldPauseNow());
  loadPoster();
  if (source instanceof Blob) {
    void source.arrayBuffer().then((buffer) => {
      if (!active() || failed) return;
      payload = { pkgBuffer: buffer };
      sendLoad();
    }).catch(fallback);
  } else {
    sendLoad();
  }
}

async function loadWallpaper(preferNext = false): Promise<void> {
  if (pageHidden) return;
  const request = ++loadRequest;
  const meta = await resolveTargetMeta(preferNext);
  if (request !== loadRequest) return;
  if (!meta) {
    lastError = undefined;
    replacedMedia.clear();
    reloadRequested = false;
    ++renderRun;
    clearStageSlots();
    postToParent({ margin: 'wp-state', status: 'empty' });
    return;
  }

  const forceReload = replacedMedia.delete(meta.id) || reloadRequested;
  reloadRequested = false;
  if (!forceReload && lastError?.id === meta.id) {
    postToParent(lastError);
    return;
  }
  lastError = undefined;
  if (!forceReload && current?.meta.id === meta.id && !pending && !loadingId) {
    applyOptics();
    if (meta.accent) postToParent({ margin: 'wp-accent', colors: meta.accent });
    reportState(meta);
    return;
  }

  // 已经在加载同一张壁纸，直接复用在途任务，不递增 renderRun 误杀正在解码的首帧
  if (!forceReload && loadingId === meta.id) {
    applyOptics();
    return;
  }

  const run = ++renderRun;
  disposeSlot(pending);
  pending = null;
  loadingId = meta.id;
  autoplayBlocked = false;

  let src = '';
  let objectUrl: string | null = null;
  let isVideo = meta.kind === 'video' || meta.kind === 'scene-video';

  if (meta.kind === 'url') {
    const safe = meta.url ? isSafeHttpsMediaUrl(meta.url) : null;
    if (!safe) {
      failWallpaper(meta, '无效的 HTTPS 链接');
      return;
    }
    src = safe;
    isVideo = meta.mime.startsWith('video/') || /\.(?:mp4|webm|m4v|mov|ogv)(?:[?#]|$)/i.test(safe);
  } else {
    let rec: Awaited<ReturnType<typeof getWallpaperMedia>>;
    try {
      rec = await getWallpaperMedia(meta.id);
    } catch (error) {
      if (run === renderRun) failWallpaper(meta, error instanceof Error ? error.message : '读取本地壁纸数据失败');
      return;
    }
    if (run !== renderRun) return;

    let blob = rec?.blob && (!rec.blob.type || rec.blob.type === 'application/octet-stream') && meta.mime
      ? rec.blob.slice(0, rec.blob.size, meta.mime) : rec?.blob;
    if ((meta.kind === 'scene-image' || meta.previewOnly) && meta.sceneSourceBytes === undefined) {
      const poster = rec?.thumb ?? blob;
      blob = await stillScenePoster(poster).catch(() => undefined);
      if (run !== renderRun) return;
    }
    if (meta.kind === 'web') {
      // Repaired legacy records may still carry the Workshop's animated preview.
      if (blob && /gif|webp|apng/i.test(blob.type)) blob = await stillScenePoster(blob).catch(() => undefined);
      if (run !== renderRun) return;
      if (chrome.runtime.getManifest().sandbox?.pages?.includes('wallpaper-visualizer.html')) {
        if (!rec?.webPackage) {
          failWallpaper(meta, '网页壁纸的本地资源不完整，请重新扫描原目录后修复');
          return;
        }
        loadSandboxWallpaper(run, meta, rec.webPackage, blob, rec.projectJson);
        return;
      }
      if (!blob?.size) {
        failWallpaper(meta, '当前浏览器版本不支持此网页壁纸，作品没有可显示的静态封面');
        return;
      }
    }
    if (!isVideo && meta.hasScenePkg && rec?.scenePkg?.size
      && chrome.runtime.getManifest().sandbox?.pages?.includes('wallpaper-sandbox.html')) {
      loadSandboxWallpaper(run, meta, rec.scenePkg, blob, rec.projectJson);
      return;
    }
    if (!blob?.size) {
      const reason = meta.kind === 'scene-image' ? '场景未运行，静态封面不可用，请重新导入原作品' : '本地媒体已丢失，请重新导入';
      failWallpaper(meta, reason);
      return;
    }
    if (!isVideo && blob.type.startsWith('video/')) isVideo = true;
    objectUrl = URL.createObjectURL(blob);
    src = objectUrl;
  }

  if (sandbox && sandbox.slot !== current) disposeSlot(sandbox.slot);
  const { el: slotEl, fx: fxEl } = createSlotElements(meta);

  if (meta.kind === 'scene-image' || meta.kind === 'web' || meta.previewOnly) slotEl.dataset.sceneState = 'preview';
  if (meta.kind === 'web') slotEl.dataset.sceneReason = 'unsupported-web-browser';
  const events = new AbortController();
  const timers: number[] = [];

  let media: HTMLVideoElement | HTMLImageElement;
  if (isVideo) {
    const video = document.createElement('video');
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = !shouldPauseNow();
    video.preload = 'auto';
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('loop', '');
    const rate = clampWallpaperRate(config.rate);
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
    media = video;
  } else {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    media = img;
  }

  fxEl.append(media);
  stage.append(slotEl);
  applyOptics();

  const nextSlot: ActiveSlot = { el: slotEl, media, objectUrl, meta, events, timers };
  pending = nextSlot;
  let revealed = false;

  const reveal = () => {
    if (revealed) return;
    revealed = true;
    if (run !== renderRun) { disposeSlot(nextSlot); return; }
    if (pending === nextSlot) pending = null;
    loadingId = '';
    const prev = current;
    current = nextSlot;
    requestAnimationFrame(() => { nextSlot.el.classList.add('on'); });
    disposeSlot(prev, prev ? 460 : 0);
    if (media instanceof HTMLVideoElement) {
      const rate = clampWallpaperRate(config.rate);
      media.defaultPlaybackRate = rate;
      media.playbackRate = rate;
      syncPlayback(media, meta);
    } else {
      stopWatchdog();
    }
    void maybeSampleAndPublishAccent(meta, media);
    reportState(meta);
  };

  let retried = false;
  const fail = () => {
    // Even an outgoing video can fail while its replacement is still loading.
    if (current === nextSlot && run !== renderRun) {
      current = null;
      stopWatchdog();
    }
    if (run !== renderRun) { disposeSlot(nextSlot); return; }
    if (media instanceof HTMLVideoElement && media.error && media.error.code <= 3 && !retried) {
      retried = true;
      media.load();
      if (!shouldPauseNow()) ensureVideoPlaying(media, meta);
      return;
    }
    let reason = '媒体加载失败';
    if (media instanceof HTMLVideoElement && media.error) {
      const codeMap: Record<number, string> = {
        1: '视频加载被中断',
        2: meta.kind === 'url' ? '网络媒体读取失败，请检查连接或直链后重试' : '本地媒体读取失败，请重试或重新导入',
        3: '视频解码失败',
        4: '浏览器不支持该视频编码格式（常见如 HEVC/H.265）',
      };
      reason = codeMap[media.error.code] || media.error.message || reason;
    }
    failWallpaper(meta, reason);
  };

  if (media instanceof HTMLVideoElement) {
    const sig = { signal: events.signal };
    media.addEventListener('loadeddata', reveal, { once: true, signal: events.signal });
    media.addEventListener('canplay', () => {
      reveal();
      if (current === nextSlot && !shouldPauseNow() && media.paused) ensureVideoPlaying(media, meta);
    }, sig);
    media.addEventListener('playing', () => {
      if (current === nextSlot && autoplayBlocked) {
        autoplayBlocked = false;
        reportState(meta);
      }
    }, sig);
    media.addEventListener('ended', () => {
      if (current === nextSlot && !shouldPauseNow()) {
        try { media.currentTime = 0; } catch { /* ignore */ }
        ensureVideoPlaying(media, meta);
      }
    }, sig);
    media.addEventListener('pause', () => {
      if (current === nextSlot && !shouldPauseNow() && !media.ended && !autoplayBlocked) {
        timers.push(window.setTimeout(() => {
          if (current === nextSlot && !shouldPauseNow() && media.paused) ensureVideoPlaying(media, meta);
        }, 250));
      }
    }, sig);
    media.addEventListener('error', fail, sig);
    media.src = src;
    if (!shouldPauseNow()) ensureVideoPlaying(media, meta);
  } else {
    media.addEventListener('load', reveal, { once: true, signal: events.signal });
    media.addEventListener('error', fail, { once: true, signal: events.signal });
    media.src = src;
  }
}

window.addEventListener('message', (event: MessageEvent<ParentToStageMessage>) => {
  if (!isAllowedStageParentOrigin(event.origin, extOrigin)) return;
  if (window.parent !== window && event.source !== window.parent) return;
  parentOrigin = event.origin;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.margin === 'wp-config') {
    const prevRotate = config.rotate;
    const prevId = config.wallpaperId;
    config = {
      wallpaperId: String(data.config.wallpaperId || ''),
      blur: clampWallpaperBlur(data.config.blur),
      fit: data.config.fit === 'contain' ? 'contain' : 'cover',
      rate: clampWallpaperRate(data.config.rate),
      rotate: data.config.rotate,
      paused: !!data.config.paused,
      reducedMotion: !!data.config.reducedMotion,
      fpsCap: readFpsCap(data.config.fpsCap),
    };
    applyOptics();
    if (prevRotate !== config.rotate) scheduleRotation();
    const targetMismatch = config.rotate !== 'visit' && !!config.wallpaperId && current?.meta.id !== config.wallpaperId;
    if (!current || prevId !== config.wallpaperId || targetMismatch || (prevRotate !== config.rotate && config.rotate !== 'visit')) {
      void loadWallpaper(false);
    } else if (current) {
      reportState(current.meta);
    }
  } else if (data.margin === 'wp-pause') {
    config.paused = !!data.paused;
    config.reducedMotion = !!data.reducedMotion;
    if ('fpsCap' in data) config.fpsCap = readFpsCap(data.fpsCap);
    syncStagePlayback();
    if (current) reportState(current.meta);
  } else if (data.margin === 'wp-pointer') {
    if (!sandbox?.run || sandbox.slot !== current || shouldPauseNow()) return;
    if (!Number.isFinite(data.u) || !Number.isFinite(data.v) || data.u < 0 || data.u > 1 || data.v < 0 || data.v > 1) return;
    sandbox.frame.contentWindow?.postMessage({ margin: 'wwgl-pointer', u: data.u, v: data.v }, '*');
  } else if (data.margin === 'wp-wake') {
    autoplayBlocked = false;
    syncStagePlayback();
  } else if (data.margin === 'wp-reload') {
    visitPickedId = '';
    reloadRequested = true;
    void loadWallpaper();
  }
});

document.addEventListener('visibilitychange', () => {
  syncStagePlayback();
  if (current) reportState(current.meta);
});

window.addEventListener('pagehide', () => {
  pageHidden = true;
  ++loadRequest;
  ++renderRun;
  clearInterval(rotateTimer);
  lastError = undefined;
  replacedMedia.clear();
  reloadRequested = false;
  clearStageSlots();
});

window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  pageHidden = false;
  scheduleRotation();
  void loadWallpaper();
});

async function handleLibraryChange(activeId?: string, replacedId?: string): Promise<void> {
  if (replacedId && (current?.meta.id === replacedId || loadingId === replacedId || lastError?.id === replacedId)) {
    replacedMedia.add(replacedId);
  }
  if (activeId && config.rotate !== 'visit') {
    config.wallpaperId = activeId;
  } else if (!config.wallpaperId && typeof chrome !== 'undefined' && chrome.storage?.local) {
    const r = await chrome.storage.local.get('margin:settings').catch(() => null);
    const savedId = (r?.['margin:settings'] as { bg?: { wallpaperId?: unknown } } | undefined)?.bg?.wallpaperId;
    if (!config.wallpaperId && typeof savedId === 'string' && savedId) config.wallpaperId = savedId;
  }
  void loadWallpaper();
}

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[BG_WALLPAPER_REV_KEY]) {
      const val = changes[BG_WALLPAPER_REV_KEY].newValue as { activeId?: string; replacedId?: string } | number | undefined;
      const activeId = typeof val === 'object' && val ? val.activeId : undefined;
      const replacedId = typeof val === 'object' && val ? val.replacedId : undefined;
      void handleLibraryChange(activeId, replacedId);
    }
  });
} else if (typeof BroadcastChannel !== 'undefined') {
  // The writer broadcasts after the storage revision is committed. Consume only one copy.
  const ch = new BroadcastChannel(WALLPAPER_CHANNEL);
  ch.addEventListener('message', (e) => {
    const d = e.data as { activeId?: string; replacedId?: string } | null;
    void handleLibraryChange(d?.activeId, d?.replacedId);
  });
}

postToParent({ margin: 'wp-ready' });
