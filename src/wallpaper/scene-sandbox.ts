/**
 * Wallpaper Engine WebGL scene sandbox page (wallpaper-sandbox.html entry, runs inside an iframe):
 * executes untrusted scene.pkg in an isolated environment via webwallgl and talks to the parent stage with the `wwgl-*` postMessage protocol
 * (load/ctrl/pointer/audio/dispose; run sequence numbers invalidate stale loads); scene scripts run inside the webwallgl sandbox with
 * localAssets disabled, rendering DPR tightens with blur, and first-frame timeout determination belongs to the stage (mountTimeoutMs=0).
 */
import { bytesSource, createScene, type Fit, type SceneInstance } from 'webwallgl';

type SceneControls = {
  fit: Fit;
  paused: boolean;
  fps: number;
  blur?: number;
};

type LoadMsg = SceneControls & {
  margin: 'wwgl-load';
  run: number;
  id: string;
  pkgBuffer: ArrayBuffer;
  project?: { general?: { supportsaudioprocessing?: boolean } } | null;
};

type CtrlMsg = SceneControls & {
  margin: 'wwgl-ctrl';
  run: number;
};

type PointerMsg = {
  margin: 'wwgl-pointer';
  u: number;
  v: number;
  buttons?: number;
};

type DisposeMsg = { margin: 'wwgl-dispose' };

type AudioMsg = { margin: 'wwgl-audio'; run: number; bands: Float32Array | null };
type HostToSandboxMsg = LoadMsg | CtrlMsg | PointerMsg | DisposeMsg | AudioMsg;

const silence = new Float32Array(64);
const silentFrame = { left: silence, right: silence };
let spectrum: { left: Float32Array; right: Float32Array } = silentFrame;
let sampleTime = 0;

const host = document.getElementById('host')!;
let instance: SceneInstance | null = null;
let activeRun = 0;
let controls: SceneControls | null = null;
let applied: SceneControls | null = null;

function post(msg: Record<string, unknown>): void {
  try { window.parent.postMessage(msg, '*'); }
  catch { /* ignore */ }
}

function teardown(): void {
  const prev = instance;
  instance = null;
  spectrum = silentFrame;
  sampleTime = 0;
  controls = applied = null;
  if (prev) {
    try { prev.destroy({ releasePkgCache: true }); } catch { /* ignore */ }
  }
  host.replaceChildren();
}

function renderDpr(blur = 0): number {
  const maxDpr = blur >= 6 ? 0.85 : 1.1;
  return Math.min(window.devicePixelRatio || 1, maxDpr);
}

function sceneFps(fps: number): number {
  return Math.max(1, Math.min(60, Math.round(fps || 45)));
}

function applyControls(): void {
  if (!instance || !controls || !applied) return;
  const prev = applied;
  const next = controls;
  applied = next;
  if (next.fit !== prev.fit) instance.setFit(next.fit === 'contain' ? 'contain' : 'cover');
  if (next.fps !== prev.fps) instance.setFps(sceneFps(next.fps));
  const dpr = renderDpr(next.blur);
  if (dpr !== renderDpr(prev.blur)) instance.setRenderDpr?.(dpr);
  if (next.paused !== instance.paused) {
    if (next.paused) instance.pause();
    else instance.resume();
  }
}

async function handleLoad(msg: LoadMsg): Promise<void> {
  const run = msg.run;
  if (!Number.isSafeInteger(run) || run <= activeRun) return;
  activeRun = run;
  teardown();
  controls = msg;
  const root = document.createElement('div');
  root.style.cssText = 'position:absolute;inset:0';
  host.append(root);

  const fail = (message: string) => {
    if (run !== activeRun || !controls) return;
    teardown();
    post({ margin: 'wwgl-error', run, message });
  };
  try {
    // Keep the instance available while its first frame is loading so switches can cancel it.
    const wp = createScene(root, {
      fit: msg.fit === 'contain' ? 'contain' : 'cover',
      renderDpr: renderDpr(msg.blur),
      fps: sceneFps(msg.fps),
      volume: 0,
      audio: msg.project?.general?.supportsaudioprocessing !== false
        ? { snapshot: () => performance.now() - sampleTime < 500 ? spectrum : silentFrame }
        : null,
      autoplay: !msg.paused,
      scripts: true,
      localAssets: 'off',
      autoQuality: true,
      bake: false,
      // The stage owns the first-frame deadline and suspends it in background tabs.
      mountTimeoutMs: 0,
      onError: (err) => fail(err?.message || 'WebGL2 渲染异常'),
    });
    instance = wp;
    await wp.load(bytesSource(msg.pkgBuffer, msg.project, msg.id));
    if (run !== activeRun || instance !== wp) return;
    const c = wp.canvas;
    if (!c || c.width <= 0 || c.height <= 0) {
      fail('WebGL2 画布未生成有效尺寸');
      return;
    }
    applied = msg;
    applyControls();
    post({ margin: 'wwgl-ready', run, width: c.width, height: c.height });
  } catch (err) {
    fail(err instanceof Error ? err.message : 'WebGL2 场景初始化失败');
  }
}

window.addEventListener('message', (event: MessageEvent<HostToSandboxMsg>) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.margin === 'wwgl-load') {
    void handleLoad(data);
  } else if (data.margin === 'wwgl-audio' && data.run === activeRun) {
    const bands = data.bands;
    spectrum = bands instanceof Float32Array && bands.length === 128
      ? { left: bands.subarray(0, 64), right: bands.subarray(64) } : silentFrame;
    sampleTime = performance.now();
  } else if (data.margin === 'wwgl-ctrl') {
    if (data.run !== activeRun || !instance) return;
    controls = data;
    try { applyControls(); } catch { /* ignore */ }
  } else if (data.margin === 'wwgl-pointer') {
    try { instance?.pushPointer(data.u, data.v, data.buttons ?? 0); } catch { /* ignore */ }
  } else if (data.margin === 'wwgl-dispose') {
    activeRun++;
    teardown();
  }
});

window.addEventListener('pagehide', () => {
  activeRun++;
  teardown();
});

post({ margin: 'wwgl-boot' });
