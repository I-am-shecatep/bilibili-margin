// Host for the bundled MIT Audio Visualizer (Workshop 893418273). A fresh frame
// owns exactly one instance of the original classic script and its global state.
export {};

type Properties = Record<string, { value: unknown }>;
type Listener = (spectrum: Float32Array) => void;
interface VisualizerWindow extends Window {
  visualizerHost: {
    initialize(): void;
    tickSecond(): void;
    asset(path: string): string;
    setVideo(path: string | null): void;
  };
  wallpaperPropertyListener: { applyUserProperties(props: Properties): void };
  wallpaperRegisterAudioListener(listener: Listener): void;
  wallpaperRequestRandomFileForProperty(): void;
  run(): void;
}

const author = window as unknown as VisualizerWindow;
const parentOrigin = new URL(location.href).origin;
const video = document.querySelector<HTMLVideoElement>('#bgvid')!;
const silence = new Float32Array(128);
const urls = new Map<string, string>();
let files: Record<string, Blob> = {};
let run = 0;
let disposed = false;
let ready = false;
let paused = false;
let fps = 30;
let frame = 0;
let lastDraw = -Infinity;
let lastSecond = -Infinity;
let videoPath: string | null = null;
let listener: Listener | null = null;
let bands = silence;
let sampleAt = -Infinity;
const images = new Map<string, HTMLImageElement>();
const pausedBackgrounds = new Map<HTMLElement, { live: string; still: string }>();

function post(margin: string, extra: Record<string, unknown> = {}): void {
  window.parent.postMessage({ margin, run, ...extra }, parentOrigin);
}

function dispose(): void {
  disposed = true;
  ready = false;
  cancelAnimationFrame(frame);
  video.pause();
  video.removeAttribute('src');
  video.load();
  urls.clear();
  images.clear();
  pausedBackgrounds.clear();
  files = {};
  bands = silence;
  listener = null;
}

function fail(error: unknown): void {
  if (disposed) return;
  post('wwgl-error', { message: error instanceof Error ? error.message : String(error) });
  dispose();
}

// Chromium's extension sandbox has an opaque origin and rejects blob:null
// subresource requests. Convert only the author's selected raster/video files
// to local data URLs, with a MIME type derived from the supported file format.
const mediaTypes: Record<string, string> = {
  gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', webm: 'video/webm',
};

async function prepareAsset(path: string): Promise<void> {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (!Object.hasOwn(files, path) || !(files[path] instanceof Blob) || !files[path].size || !Object.hasOwn(mediaTypes, ext)) {
    throw new Error('原作所需的本地媒体缺失或格式不支持：' + path);
  }
  const file = files[path];
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file.slice(0, file.size, mediaTypes[ext]));
  });
  if (!disposed) urls.set(path, url);
}

function localUrl(path: string): string {
  const url = urls.get(path);
  if (!url) throw new Error('原作所需的本地资源缺失：' + path);
  return url;
}

author.visualizerHost = {
  initialize() { throw new Error('作者脚本未加载'); },
  tickSecond() {},
  asset(path) {
    if (!/\.(?:gif|png|jpe?g|webp|bmp|avif)$/i.test(path)) throw new Error('无法读取原作图片：' + path);
    const url = localUrl(path);
    if (!images.has(path)) {
      const img = new Image();
      img.src = url;
      images.set(path, img);
    }
    return url;
  },
  setVideo(path) { videoPath = path; },
};
author.wallpaperRegisterAudioListener = (callback) => { listener = callback; };
author.wallpaperRequestRandomFileForProperty = () => {
  throw new Error('该预设需要 Wallpaper Engine 的本地幻灯片目录。');
};

// Map the author's font names to the bundled workshop font filenames; imported
// stylesheets, scripts, and HTML never enter the document.
const fontFiles: Record<string, string> = {
  sensations_and_qualitiesRg: 'sensations_and_qualities-webfont',
  special_eliteregular: 'specialelite-webfont', still_timeregular: 'still_time-webfont',
  timeburnerregular: 'timeburnernormal-webfont', waltographregular: 'waltograph42-webfont',
  changa_oneregular: 'changaone-regular', didact_gothicregular: 'didactgothic-webfont',
  'digital-7regular': 'digital-7-webfont', happy_monkeyregular: 'happymonkey-regular-webfont',
  james_fajardoregular: 'james_fajardo-webfont', maven_proregular: 'mavenpro-regular-webfont',
  open_sanslight: 'open-sans.light-webfont', pompiere_regular: 'pompiere-regular-webfont',
  underground_nfregular: 'undergroundnf-webfont', albaregular: 'alba____-webfont',
  pecitabook: 'pecita-webfont', strasuaregular: 'strasua-webfont', bottixregular: 'bottix-webfont',
  vampiressregular: 'vampiress-webfont',
};
async function registerFonts(): Promise<void> {
  await Promise.all(Object.entries(fontFiles).map(async ([name, base]) => {
    const path = ['woff2', 'woff'].map(ext => 'font/' + base + '.' + ext).find(p => Object.hasOwn(files, p));
    if (path) {
      const bytes = await files[path].arrayBuffer();
      if (!disposed) document.fonts.add(new FontFace(name, bytes));
    }
  }));
}

function draw(time: number): void {
  listener?.(time - sampleAt < 500 ? bands : silence);
  if (time - lastSecond >= 1000) {
    author.visualizerHost.tickSecond();
    lastSecond = time;
  }
  author.run();
}

function animate(time: number): void {
  if (disposed || paused) return;
  try {
    if (time - lastDraw >= 1000 / fps - 1) {
      draw(time);
      lastDraw = time;
    }
    frame = requestAnimationFrame(animate);
  } catch (error) { fail(error); }
}

function syncPlayback(): void {
  if (!ready) return;
  cancelAnimationFrame(frame);
  for (const [element, image] of pausedBackgrounds) {
    element.style.backgroundImage = paused ? image.still : image.live;
  }
  if (paused) {
    bands = silence;
    video.pause();
  } else {
    if (video.hasAttribute('src')) void video.play().catch(err => {
      if (!paused && !disposed && err.name !== 'AbortError') fail(err);
    });
    frame = requestAnimationFrame(animate);
  }
}

async function prepareImages(): Promise<void> {
  await Promise.all(Array.from(images, async ([path, image]) => {
    await image.decode();
    if (disposed || !/\.(gif|webp|png|avif)$/i.test(path)) return;
    const elements = Array.from(document.querySelectorAll<HTMLElement>('#bgimg, #overlay'))
      .filter(el => el.style.backgroundImage.includes(image.src));
    if (!elements.length) return;
    // CSS GIF backgrounds have no pause API. Decode the author's first frame
    // for the paused state only. Playing always uses the original image.
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(image, 0, 0);
    const url = canvas.toDataURL('image/png');
    for (const el of elements) pausedBackgrounds.set(el, { live: el.style.backgroundImage, still: 'url("' + url + '")' });
  }));
}

interface Control { paused: boolean; fps: number }
function control(data: Control): void {
  paused = Boolean(data.paused);
  fps = Math.max(1, Math.min(Number(data.fps) || 30, 60));
}

// The original program uses these Workshop slider values as loop bounds or
// increments. Validate the author's published ranges before entering a frame.
function checkLoopBounds(props: Properties): void {
  const bounds: Record<string, [number, number]> = {
    audiocount: [1, 896], barsarc: [0, 360], barsrotate: [0, 360],
    particlenum: [0, 25], particlenumaudio: [0, 25],
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    if (!props[key]) continue;
    const value = props[key].value;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error('作者预设参数超出范围：' + key);
    }
  }
}

interface Load extends Control {
  run: number;
  project?: { general?: { properties?: Properties } };
  webPackage?: { entry?: string; files?: Record<string, Blob> };
}
async function load(data: Load): Promise<void> {
  if (run || disposed) return;
  run = data.run;
  try {
    if (data.webPackage?.entry !== 'index.html' || !data.webPackage.files) throw new Error('缺少 Audio Visualizer 母作品');
    files = data.webPackage.files;
    control(data);
    const props = data.project?.general?.properties ?? {};
    checkLoopBounds(props);
    const paths = new Set<string>();
    for (const key of ['backgroundimage', 'backgroundimagef', 'logoimage']) {
      const path = props[key]?.value;
      if (typeof path === 'string' && path) paths.add(path);
    }
    if (props.backgroundsource?.value === 4) paths.add(String(props.backgroundvideonumber?.value) + '.webm');
    await Promise.all([registerFonts(), ...Array.from(paths, prepareAsset)]);
    if (disposed) return;
    author.visualizerHost.initialize();
    author.wallpaperPropertyListener.applyUserProperties(props);
    const media: Promise<void>[] = [prepareImages()];
    if (videoPath) {
      const url = localUrl(videoPath);
      media.push(new Promise((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true });
        video.addEventListener('error', () => reject(new Error('无法解码原作视频：' + videoPath)), { once: true });
        video.src = url;
      }));
    }
    await Promise.all(media);
    if (disposed) return;
    draw(performance.now());
    ready = true;
    syncPlayback();
    const canvas = document.querySelector('canvas')!;
    post('wwgl-ready', { width: canvas.width, height: canvas.height });
  } catch (error) { fail(error); }
}

window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data;
  if (event.source !== window.parent || event.origin !== parentOrigin || window.parent === window || !data) return;
  if (data.margin === 'wwgl-dispose') { dispose(); return; }
  if (disposed) return;
  if (data.margin === 'wwgl-load') { void load(data); return; }
  if (!run || data.run !== run) return;
  if (data.margin === 'wwgl-ctrl') {
    const wasPaused = paused;
    control(data);
    if (wasPaused !== paused) syncPlayback();
  } else if (data.margin === 'wwgl-audio' && !paused) {
    bands = data.bands instanceof Float32Array && data.bands.length === 128 ? data.bands : silence;
    sampleAt = performance.now();
  }
});
video.addEventListener('error', () => { if (ready) fail(new Error('原作视频播放中断')); });
window.addEventListener('pagehide', dispose, { once: true });
window.addEventListener('load', () => post('wwgl-boot'), { once: true });
