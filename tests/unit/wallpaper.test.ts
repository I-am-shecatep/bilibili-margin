import { describe, expect, it, vi } from 'vitest';
import type { WallpaperMeta } from '../../src/shared/wallpaper';
import {
  clampWallpaperBlur,
  clampWallpaperRate,
  isAllowedStageParentOrigin,
  isSafeHttpsMediaUrl,
  pickAccentForeground,
} from '../../src/shared/wallpaper';
import { DEFAULTS, sanitizeSettings } from '../../src/shared/settings';
import { accentFromWeSchemeColor, buildWallpaperAccent, contrastRatio, extractAccentFromRgba, hasOpaquePixels, hexToRgb } from '../../src/wallpaper/accent';
import { decodeDxt1, extractSceneFromPkg, extractTexMedia, lz4DecompressBlock, parsePkgIndex, readScenePackageIndex } from '../../src/wallpaper/pkg-scene';
import { parseProjectJson, scanDirectoryHandle, scanFileList } from '../../src/wallpaper/we-scanner';

const makeFileHandle = (name: string, content: string, type: string) => ({
  kind: 'file' as const,
  name,
  getFile: async () => new File([content], name, { type }),
});
const makeDirHandle = (name: string, entries: Record<string, unknown>): FileSystemDirectoryHandle => ({
  kind: 'directory',
  name,
  getDirectoryHandle: async (k: string) => {
    const v = entries[k] as { kind?: string } | undefined;
    if (!v || v.kind !== 'directory') throw new DOMException('Not found', 'NotFoundError');
    return v as FileSystemDirectoryHandle;
  },
  getFileHandle: async (k: string) => {
    const v = entries[k] as { kind?: string } | undefined;
    if (!v || v.kind !== 'file') throw new DOMException('Not found', 'NotFoundError');
    return v as FileSystemFileHandle;
  },
  async *[Symbol.asyncIterator]() {
    for (const [k, v] of Object.entries(entries)) yield [k, v];
  },
} as unknown as FileSystemDirectoryHandle);


function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function i32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, v, true);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

function sizedStr(s: string): Uint8Array {
  const raw = new TextEncoder().encode(s);
  return concatBytes(i32(raw.length), raw);
}

function nstr(s: string): Uint8Array {
  const raw = new TextEncoder().encode(s);
  return concatBytes(raw, new Uint8Array([0]));
}

it('shows the Scene poster before WebGL, reuses the frame, and falls back to the loaded poster', async () => {
  class ElementStub extends EventTarget {
    className = '';
    classList = new Set<string>() as Set<string> & { remove(value: string): void };
    dataset: Record<string, string> = {};
    style = { visibility: '', setProperty() {} };
    children: ElementStub[] = [];
    parent?: ElementStub;
    src = '';
    constructor() { super(); this.classList.remove = (value) => { this.classList.delete(value); }; }
    setAttribute() {}
    append(child: ElementStub) { child.parent = this; this.children.push(child); }
    prepend(child: ElementStub) { child.parent = this; this.children.unshift(child); }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
      this.parent = undefined;
    }
  }
  class VideoStub extends ElementStub {}
  class IframeStub extends ElementStub {
    contentWindow = { postMessage: vi.fn<(data: { margin: string; run: number }) => void>() };
  }
  const stage = new ElementStub();
  const parent = { postMessage: vi.fn() };
  const win = new EventTarget();
  const origin = 'https://www.bilibili.com';
  const post = (data: object, source: object = parent) => {
    win.dispatchEvent(Object.assign(new Event('message'), { data, source, origin }));
  };
  const config = (id: string) => post({
    margin: 'wp-config',
    config: { wallpaperId: id, fit: 'cover', blur: 0, rate: 1, rotate: 'off', paused: false, reducedMotion: false },
  });
  const meta = (id: string): WallpaperMeta => ({
    id, title: id, kind: 'scene-image', source: 'folder', mime: 'image/jpeg', size: 8,
    hasScenePkg: true, inRotation: true, addedAt: 0, accent: ['#ffffff', '#ffffff', '#111112'], accentVer: 2,
  });
  vi.doMock('../../src/wallpaper/db', () => ({
    getWallpaperMeta: async (id: string) => meta(id),
    getWallpaperMedia: async () => ({ blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), scenePkg: new Blob(['pkg']) }),
    publishWallpaperAccent: async () => {},
  }));
  vi.useFakeTimers();
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  vi.stubGlobal('window', Object.assign(win, { parent, setTimeout }));
  vi.stubGlobal('location', { origin: 'chrome-extension://margin' });
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    getElementById: () => stage, referrer: origin, hidden: false,
    createElement: (tag: string) => tag === 'iframe' ? new IframeStub() : new ElementStub(),
  }));
  vi.stubGlobal('chrome', { runtime: {
    getURL: (path: string) => path,
    getManifest: () => ({ sandbox: { pages: ['wallpaper-sandbox.html'] } }),
  } });
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('HTMLVideoElement', VideoStub);
  vi.stubGlobal('HTMLIFrameElement', IframeStub);
  try {
    await import('../../src/wallpaper/stage');
    config('first');
    await vi.advanceTimersByTimeAsync(0);
    const slot = stage.children[0];
    const fx = slot.children[0];
    const [firstPoster, frame] = fx.children as [ElementStub, IframeStub];
    firstPoster.dispatchEvent(new Event('load'));
    expect(slot.classList.has('on')).toBe(true);
    expect(slot.dataset.sceneState).toBe('poster');
    expect(slot.dataset.webglReady).toBeUndefined();
    post({ margin: 'wwgl-boot' }, frame.contentWindow);
    const firstRun = frame.contentWindow.postMessage.mock.calls.find(([msg]) => msg.margin === 'wwgl-load')![0].run;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(slot.dataset.sceneState).toBe('poster');
    post({ margin: 'wp-pause', paused: true }, parent);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(slot.dataset.sceneState).toBe('poster');
    post({ margin: 'wp-pause', paused: false }, parent);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(slot.dataset.sceneState).toBe('poster');
    post({ margin: 'wwgl-ready', run: firstRun }, frame.contentWindow);
    expect(slot.dataset.webglReady).toBe('true');
    expect(frame.classList.has('ready')).toBe(true);
    post({ margin: 'wp-pause', paused: true, reducedMotion: false, fpsCap: 24 });
    expect(frame.contentWindow.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      margin: 'wwgl-ctrl', run: firstRun, paused: true, fps: 24,
    }), '*');
    await vi.advanceTimersByTimeAsync(380);
    expect(fx.children).toEqual([frame]);
    expect(revoke).toHaveBeenCalledWith(firstPoster.src);

    config('second');
    await vi.advanceTimersByTimeAsync(0);
    expect(stage.children).toEqual([slot]);
    expect(fx.children[1]).toBe(frame);
    const secondPoster = fx.children[0];
    secondPoster.dispatchEvent(new Event('load'));
    const secondRun = frame.contentWindow.postMessage.mock.calls.filter(([msg]) => msg.margin === 'wwgl-load')[1][0].run;
    expect(secondRun).toBeGreaterThan(firstRun);
    expect(slot.dataset.wpId).toBe('second');
    post({ margin: 'wwgl-ready', run: firstRun }, frame.contentWindow);
    expect(slot.dataset.sceneState).toBe('poster');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fx.children).toEqual([secondPoster]);
    expect(slot.classList.has('on')).toBe(true);
    expect(slot.classList.has('ambient')).toBe(false);
    expect(slot.dataset.sceneState).toBe('preview');
    expect(parent.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ sceneFallback: true, status: 'paused', reason: 'static-preview' }), origin);
    expect(slot.dataset.webglReady).toBeUndefined();
    expect(revoke).not.toHaveBeenCalledWith(secondPoster.src);
  } finally {
    win.dispatchEvent(new Event('pagehide'));
    revoke.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock('../../src/wallpaper/db');
  }
  expect(stage.children).toEqual([]);
});

function buildSyntheticPkg(files: { path: string; data: Uint8Array }[]): Uint8Array {
  let offset = 0;
  const headerParts: Uint8Array[] = [sizedStr('PKGV0002'), i32(files.length)];
  const bodyParts: Uint8Array[] = [];
  for (const f of files) {
    headerParts.push(sizedStr(f.path), u32(offset), u32(f.data.length));
    bodyParts.push(f.data);
    offset += f.data.length;
  }
  return concatBytes(...headerParts, ...bodyParts);
}

function buildSyntheticTex(opts: {
  ver: number;
  format: number;
  flags?: number;
  w: number;
  h: number;
  freeImage?: number;
  isMp4?: boolean;
  lz4?: boolean;
  decompSize?: number;
  payload: Uint8Array;
}): Uint8Array {
  const parts: Uint8Array[] = [
    nstr('TEXV0005'),
    nstr('TEXI0001'),
    i32(opts.format),
    i32(opts.flags ?? 0),
    i32(opts.w),
    i32(opts.h),
    i32(opts.w),
    i32(opts.h),
    u32(0),
    nstr(`TEXB000${opts.ver}`),
    i32(1), // imageCount
  ];
  if (opts.ver >= 3) parts.push(i32(opts.freeImage ?? -1));
  if (opts.ver >= 4) parts.push(i32(opts.isMp4 ? 1 : 0));
  parts.push(i32(1), i32(opts.w), i32(opts.h));
  if (opts.ver >= 2) parts.push(i32(opts.lz4 ? 1 : 0), i32(opts.decompSize ?? 0));
  parts.push(i32(opts.payload.length), opts.payload);
  return concatBytes(...parts);
}

describe('live wallpaper shared validators and settings', () => {
  it('validates stage parent origins and HTTPS media URLs strictly', () => {
    expect(isAllowedStageParentOrigin('https://www.bilibili.com')).toBe(true);
    expect(isAllowedStageParentOrigin('https://t.bilibili.com')).toBe(true);
    expect(isAllowedStageParentOrigin('https://space.bilibili.com')).toBe(true);
    expect(isAllowedStageParentOrigin('chrome-extension://abc123', 'chrome-extension://abc123')).toBe(true);
    expect(isAllowedStageParentOrigin('https://bilibili.com.evil.com')).toBe(false);
    expect(isAllowedStageParentOrigin('http://www.bilibili.com')).toBe(false);
    expect(isAllowedStageParentOrigin('')).toBe(false);

    expect(isSafeHttpsMediaUrl('https://cdn.example.com/a.mp4')).toBe('https://cdn.example.com/a.mp4');
    expect(isSafeHttpsMediaUrl('http://cdn.example.com/a.mp4')).toBeNull();
    expect(isSafeHttpsMediaUrl('file:///C:/a.mp4')).toBeNull();
    expect(isSafeHttpsMediaUrl('https://user:pass@cdn.example.com/a.mp4')).toBeNull();
  });

  it('clamps wallpaper blur, rate, and sanitizes settings cleanly', () => {
    expect(clampWallpaperBlur(-5)).toBe(0);
    expect(clampWallpaperBlur(99)).toBe(24);
    expect(clampWallpaperBlur(7.6)).toBe(8);
    expect(clampWallpaperRate(0.9)).toBe(1);
    expect(clampWallpaperRate(1.4)).toBe(1.5);
    expect(clampWallpaperRate(NaN)).toBe(1);

    const s = sanitizeSettings({
      accent: 'wallpaper',
      bg: { mode: 'wallpaper', wallpaperId: 'we-2876797752', blur: 12, fit: 'contain', rate: 1.25, rotate: '15m' },
    });
    expect(s?.accent).toBe('wallpaper');
    expect(s?.bg).toMatchObject({
      mode: 'wallpaper',
      wallpaperId: 'we-2876797752',
      blur: 12,
      fit: 'contain',
      rate: 1.25,
      rotate: '15m',
    });
    expect(DEFAULTS.bg).toMatchObject({ mode: 'random', blur: 0, fit: 'cover', rate: 1, rotate: 'off' });
  });
});

describe('32x32 chroma-weighted wallpaper accent extractor', () => {
  it('enforces WCAG AA contrast >= 4.5 across bright, dark, neon, and monochrome palettes', () => {
    const samples: [number, number, number][] = [
      [255, 240, 60],  // bright yellow
      [20, 30, 80],    // deep navy
      [245, 70, 150],  // vivid pink
      [120, 120, 120], // gray monochrome
      [5, 5, 5],       // near black
    ];
    for (const rgb of samples) {
      const [primary, lightText, darkText] = buildWallpaperAccent(rgb);
      expect(contrastRatio(primary, pickAccentForeground(primary))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(lightText, '#f5f4f1')).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(darkText, '#1a1a1c')).toBeGreaterThanOrEqual(4.5);
    }
    expect(pickAccentForeground(buildWallpaperAccent([255, 220, 40])[0])).toBe('#111112');
    expect(pickAccentForeground(buildWallpaperAccent([20, 30, 120])[0])).toBe('#ffffff');
  });

  it('extracts dominant chromatic hue from RGBA buffer while ignoring dark shadows and gray background', () => {
    const buf = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 32 * 32; i++) {
      const vivid = i < 200;
      buf[i * 4] = vivid ? 20 : 28;
      buf[i * 4 + 1] = vivid ? 180 : 28;
      buf[i * 4 + 2] = vivid ? 245 : 30;
      buf[i * 4 + 3] = 255;
    }
    const [primary, lightText, darkText] = extractAccentFromRgba(buf);
    expect(contrastRatio(primary, pickAccentForeground(primary))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightText, '#f5f4f1')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkText, '#1a1a1c')).toBeGreaterThanOrEqual(4.5);
    expect(accentFromWeSchemeColor('0.12 0.45 0.88')).not.toBeNull();
    expect(accentFromWeSchemeColor('invalid')).toBeNull();
    expect(hasOpaquePixels(new Uint8ClampedArray(32 * 32 * 4))).toBe(false);
    expect(hasOpaquePixels(buf)).toBe(true);

    // 模拟《艾尔登法环》：80% 暗青绿阴影背景 + 中心 20% 亮金主体，必须提取暖金色而非暗青绿
    const elden = new Uint8ClampedArray(32 * 32 * 4);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4;
        const inRing = x >= 10 && x <= 21 && y >= 10 && y <= 21;
        elden[i] = inRing ? 245 : 14;
        elden[i + 1] = inRing ? 182 : 38;
        elden[i + 2] = inRing ? 42 : 34;
        elden[i + 3] = 255;
      }
    }
    const [goldPrimary] = extractAccentFromRgba(elden, 32, 32);
    const [gr, gg, gb] = hexToRgb(goldPrimary);
    expect(gr).toBeGreaterThan(170);
    expect(gg).toBeGreaterThan(100);
    expect(gb).toBeLessThan(80);
  });
});

describe('Wallpaper Engine project.json and scene.pkg / LZ4 / TEXB parser', () => {
  it('parses project.json with UTF-8 BOM and trailing commas', () => {
    const proj = parseProjectJson('\uFEFF{"title": "崩坏3周年庆", "type": "video", "file": "main.mp4", "workshopid": "2876797752",}');
    expect(proj).toMatchObject({ title: '崩坏3周年庆', type: 'video', file: 'main.mp4', workshopid: '2876797752' });
    expect(parseProjectJson('not json')).toBeNull();
  });

  it('recursively scans nested media, isolates WE subtrees, reports skips, and auto-locates Steam 431960', async () => {
    const makeRelFile = (relPath: string, content: string, type = 'application/octet-stream') => {
      const name = relPath.split('/').pop()!;
      const f = new File([content], name, { type });
      Object.defineProperty(f, 'webkitRelativePath', { value: relPath });
      return f;
    };

    // 1) Mixed multi-level local folder: WE project (with internal files/ asset that must not leak) + deep nested video/image + skipped web/app
    const mixed = await scanFileList([
      makeRelFile('壁纸合集/WE/4444444/project.json', JSON.stringify({ title: '静态插画', type: 'image', file: 'bg.png', workshopid: '4444444' })),
      makeRelFile('壁纸合集/WE/4444444/bg.png', 'PNGDATA', 'image/png'),
      makeRelFile('壁纸合集/WE/4444444/files/internal.png', 'INTERNAL', 'image/png'),
      makeRelFile('壁纸合集/WE/3333333/project.json', JSON.stringify({ title: '网页壁纸', type: 'web', file: 'index.html', workshopid: '3333333' })),
      makeRelFile('壁纸合集/WE/3333333/index.html', '<html></html>', 'text/html'),
      makeRelFile('壁纸合集/二次元/4K动态/night.mp4', 'MP4DATA', 'video/mp4'),
      makeRelFile('壁纸合集/风景/mountain.webp', 'WEBPDATA', 'image/webp'),
    ]);
    expect(mixed.items[0].title).toBe('night');
    expect(mixed.items.map((x) => x.title).sort()).toEqual(['mountain', 'night', '静态插画']);
    expect(mixed.items.find((x) => x.title === 'night')?.relPath).toBe('二次元/4K动态');
    expect(mixed.items.some((x) => x.title === 'internal')).toBe(false);
    expect(mixed.stats.skippedWeb).toBe(1);
    const imgItem = mixed.items.find((x) => x.title === '静态插画')!;
    const preview = await imgItem.loadPreview();
    expect(preview?.size).toBe(7);

    // 2) Selecting parent D:\Steam automatically targets steamapps/workshop/content/431960 and ignores steamapps/common game files
    const steamParent = await scanFileList([
      makeRelFile('Steam/steamapps/common/SomeGame/cutscene.mp4', 'GAMEVID', 'video/mp4'),
      makeRelFile('Steam/steamapps/workshop/content/431960/1781466079/project.json', JSON.stringify({ title: 'Wake up', type: 'video', file: 'main.mp4', workshopid: '1781466079' })),
      makeRelFile('Steam/steamapps/workshop/content/431960/1781466079/main.mp4', 'VIDDATA', 'video/mp4'),
    ]);
    expect(steamParent.items).toHaveLength(1);
    expect(steamParent.items[0]).toMatchObject({ title: 'Wake up', kind: 'video', workshopId: '1781466079' });
  });

  it('recursively walks FileSystemDirectoryHandle trees and honors AbortSignal', async () => {
    const tree = makeDirHandle('我的壁纸', {
      动漫: makeDirHandle('动漫', {
        深层: makeDirHandle('深层', {
          'loop.mp4': makeFileHandle('loop.mp4', 'VIDEO', 'video/mp4'),
        }),
      }),
      node_modules: makeDirHandle('node_modules', {
        'ignore.png': makeFileHandle('ignore.png', 'IMG', 'image/png'),
      }),
    });

    const res = await scanDirectoryHandle(tree);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]).toMatchObject({ title: 'loop', kind: 'video', relPath: '动漫/深层' });
    expect(res.stats.dirsVisited).toBe(3);

    const ac = new AbortController();
    ac.abort();
    const aborted = await scanDirectoryHandle(tree, { signal: ac.signal });
    expect(aborted.stats.aborted).toBe(true);
    expect(aborted.items).toHaveLength(0);
  });

  it('decompresses LZ4 blocks with literals and overlapping matches', () => {
    // 4 literal bytes "ABCD" (token 0x40 + 4), then match offset=4, len=4+4=8 -> "ABCDABCDABCD" (12 bytes)
    const compressed = new Uint8Array([0x44, 65, 66, 67, 68, 4, 0]);
    const decoded = lz4DecompressBlock(compressed, 12);
    expect(new TextDecoder().decode(decoded)).toBe('ABCDABCDABCD');
    expect(() => lz4DecompressBlock(compressed, 999_999_999)).toThrow();
  });

  it.each([
    [[0x10, 65, 1, 0], 'AAAAA'],
    [[0x22, 65, 66, 2, 0], 'ABABABAB'],
    [[0x50, 65, 66, 67, 68, 69, 5, 0], 'ABCDEABCD'],
    [[0x31, 65, 66, 67, 3, 0], 'ABCABCAB'],
  ] as const)('decompresses an LZ4 match from %j', (compressed, expected) => {
    expect(new TextDecoder().decode(lz4DecompressBlock(new Uint8Array(compressed), expected.length))).toBe(expected);
  });

  it('resets the fourth DXT1 palette entry when opacity changes between blocks', () => {
    const transparent = [0x1f, 0x00, 0x00, 0xf8, 0xff, 0xff, 0xff, 0xff];
    const opaque = [0x00, 0xf8, 0x1f, 0x00, 0xff, 0xff, 0xff, 0xff];
    const rgba = decodeDxt1(new Uint8Array([...transparent, ...opaque, ...transparent]), 12, 4);
    expect(Array.from(rgba.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(rgba.slice(16, 20))).toEqual([85, 0, 170, 255]);
    expect(Array.from(rgba.slice(32, 36))).toEqual([0, 0, 0, 0]);
  });

  it('reads a scene directory across prefix boundaries without reading its media payload', async () => {
    const files = Array.from({ length: 1000 }, (_, i) => ({
      path: 'materials/' + 'x'.repeat(80) + i + '.tex', data: new Uint8Array(1),
    }));
    files.push({ path: 'scene.json', data: new Uint8Array(1024 * 1024) });
    const bytes = buildSyntheticPkg(files);
    const blob = new Blob([bytes as BlobPart]);
    const reads = vi.spyOn(blob, 'slice');
    expect(await readScenePackageIndex(blob)).toEqual(parsePkgIndex(bytes));
    expect(reads.mock.calls.length).toBeGreaterThan(1);
    expect(reads.mock.calls.every(([, end]) => end !== undefined && end < bytes.length)).toBe(true);
    expect(await readScenePackageIndex(blob.slice(0, 42))).toBeNull();
    expect(await readScenePackageIndex(blob.slice(0, -1))).toBeNull();
  });

  it('extracts embedded MP4 from PKGV + TEXB0004 scene.pkg', async () => {
    const fakeMp4 = concatBytes(
      new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
      new Uint8Array(64).fill(0x42),
    );
    const tex = buildSyntheticTex({ ver: 4, format: 0, flags: 0x20, w: 1920, h: 1080, isMp4: true, payload: fakeMp4 });
    const pkg = buildSyntheticPkg([
      { path: 'materials/effect_mask.tex', data: new Uint8Array(40) },
      { path: 'materials/background_video.tex', data: tex },
    ]);
    const index = parsePkgIndex(pkg);
    expect(index?.entries.length).toBe(2);

    const extracted = await extractSceneFromPkg(pkg);
    expect(extracted?.kind).toBe('scene-video');
    expect(extracted?.mime).toBe('video/mp4');
    expect(extracted?.width).toBe(1920);
    expect(extracted?.height).toBe(1080);
    const outBytes = new Uint8Array(await extracted!.blob.arrayBuffer());
    expect(outBytes.slice(0, 12)).toEqual(fakeMp4.slice(0, 12));
  });

  it('decodes LZ4-compressed DXT1 background texture while skipping helper masks', async () => {
    // Single 4x4 DXT1 block: c0=0xF800 (red), c1=0x001F (blue), all pixels index 0 (red)
    const dxtBlock = new Uint8Array([0x00, 0xf8, 0x1f, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const rgbaDirect = decodeDxt1(dxtBlock, 4, 4);
    expect(Array.from(rgbaDirect.slice(0, 4))).toEqual([255, 0, 0, 255]);

    // LZ4 literal-only block of 8 bytes (token = 8 << 4 = 0x80)
    const lz4Payload = concatBytes(new Uint8Array([0x80]), dxtBlock);
    const tex = buildSyntheticTex({ ver: 3, format: 7, w: 4, h: 4, lz4: true, decompSize: 8, payload: lz4Payload });
    const parsed = extractTexMedia(tex);
    expect(parsed?.kind).toBe('scene-rgba');
    if (parsed?.kind === 'scene-rgba') {
      expect(Array.from(parsed.rgba.slice(0, 4))).toEqual([255, 0, 0, 255]);
    }

    const pkg = buildSyntheticPkg([
      { path: 'materials/glow_mask.tex', data: tex },
      { path: 'materials/scene_main.tex', data: tex },
    ]);
    const extracted = await extractSceneFromPkg(pkg, async (rgba) => new Blob([rgba as BlobPart], { type: 'image/webp' }));
    expect(extracted?.kind).toBe('scene-image');
    expect(extracted?.width).toBe(4);
    expect(extracted?.height).toBe(4);
  });

  it('parses legacy TEXV0004 headers and prefers opaque background over larger transparent foreground', async () => {
    // Legacy TEXV0004 (no TEXI/TEXB strings): format=0 (RGBA8888), 4x4 opaque teal
    const rgbaOpaque = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      rgbaOpaque[i * 4] = 40; rgbaOpaque[i * 4 + 1] = 160; rgbaOpaque[i * 4 + 2] = 220; rgbaOpaque[i * 4 + 3] = 255;
    }
    const texV4 = concatBytes(
      nstr('TEXV0004'), i32(0), i32(0), i32(4), i32(4), i32(4), i32(4), i32(1), i32(4), i32(4), i32(rgbaOpaque.length), rgbaOpaque,
    );
    const parsedV4 = extractTexMedia(texV4);
    expect(parsedV4?.kind).toBe('scene-rgba');
    expect(parsedV4?.width).toBe(4);

    // Larger 8x8 mostly-transparent overlay should be rejected in favor of 4x4 opaque background
    const rgbaTransparent = new Uint8Array(8 * 8 * 4);
    const texOverlay = buildSyntheticTex({ ver: 3, format: 0, w: 8, h: 8, payload: rgbaTransparent });
    const pkg = buildSyntheticPkg([
      { path: 'materials/hero_layer.tex', data: texOverlay },
      { path: 'materials/scene_background.tex', data: texV4 },
    ]);
    const extracted = await extractSceneFromPkg(pkg, async (rgba) => new Blob([rgba as BlobPart], { type: 'image/webp' }));
    expect(extracted?.kind).toBe('scene-image');
    expect(extracted?.width).toBe(4);
    expect(extracted?.height).toBe(4);
  });

  it.each(['handle', 'files'])('imports only the matched Audio Visualizer and local preset assets (%s)', async mode => {
    const id = '893418273', presetId = '2815886475', gif = '9P{9F%M3@DYBNET(R8Y@%SV.gif';
    const css = "@font-face{src:url('one.woff2') format('woff2')}";
    // Fixture code is intentionally tiny. Model the three verified digests independently.
    const pins = new Map([
      ['fixture-html', 'a7c4ea6c6932537e87c7563fd7a8b531a7c822d46ad600c6ccc2dc202f87ad3a'],
      ['fixture-js', 'fd5c791d2d95e7cee79288f30769993a41d2897ee1cee57329be766f233cce8f'],
      [css, '5615542984b0021f351827d20a9a859ebd6b68852af5444bbdb1ab3f7749ca81'],
    ]);
    const digest = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_alg, data) => {
      const pin = pins.get(new TextDecoder().decode(data as ArrayBuffer)) ?? '00'.repeat(32);
      return Uint8Array.from(pin.match(/../g)!, pair => parseInt(pair, 16)).buffer;
    });
    try {
      const base = { title: 'Original', type: 'web', file: 'index.html', general: { properties: {
        backgroundimagef: { type: 'file', value: '' }, barheight: { type: 'slider', min: 0, value: 100 },
      } } };
      const dirs: Record<string, FileSystemDirectoryHandle> = {};
      const files: File[] = [];
      const project = (key: string, obj: unknown, assets: Record<string, string>) => {
        const roots: Record<string, unknown> = {}, children = new Map<string, Record<string, unknown>>();
        for (const [rel, text] of Object.entries({ 'project.json': JSON.stringify(obj), 'preview.jpg': 'JPEG', ...assets })) {
          const [folder, inner] = rel.split('/');
          const name = inner || folder;
          const file = new File([text], name);
          Object.defineProperty(file, 'webkitRelativePath', { value: `431960/${key}/${rel}` });
          files.push(file);
          const dir = inner ? (children.get(folder) ?? {}) : roots;
          if (inner) children.set(folder, dir);
          dir[name] = { kind: 'file', getFile: async () => file };
        }
        for (const [name, entries] of children) roots[name] = makeDirHandle(name, entries);
        dirs[key] = makeDirHandle(key, roots);
      };
      const preset = (file: string) => ({ title: 'Preset', dependency: id, preset: { backgroundimagef: file, barheight: 204 } });
      project(id, base, { 'index.html': 'fixture-html', 'main.js': 'fixture-js', 'font/font.css': css,
        'font/one.woff2': 'FONT', '1.webm': 'VID1', '2.webm': 'VID2', '3.webm': 'VID3', 'stray.png': 'UNUSED' });
      project(presetId, preset('files/' + gif), { ['files/' + gif]: 'GIF89a' });
      project('999991', preset('files/missing.gif'), {});
      project('999992', preset('../foreign.gif'), {});
      project('999993', base, { 'index.html': 'fixture-html' });
      const scan = () => mode === 'handle' ? scanDirectoryHandle(makeDirHandle('431960', dirs)) : scanFileList(files);
      const result = await scan();
      expect(result.stats.skippedWeb).toBe(1);
      const byId = (key: string) => result.items.find(i => i.workshopId === key)!;
      const source = byId(id), imported = byId(presetId);
      expect(source.kind).toBe('web');
      expect(imported.kind).toBe('web');
      expect(JSON.parse(imported.projectJson!).general.properties.barheight).toEqual({ type: 'slider', min: 0, value: 204 });
      expect(JSON.parse(source.projectJson!).general.properties.barheight.value).toBe(100);
      expect(await imported.loadPrimary()).toBeNull();
      const stopped = new AbortController();
      stopped.abort();
      await expect(imported.loadWebPackage!(stopped.signal)).rejects.toThrow();
      const original = await source.loadWebPackage!(), pack = await imported.loadWebPackage!();
      expect(Object.keys(original.files).sort()).toEqual(['1.webm', '2.webm', '3.webm', 'font/one.woff2']);
      expect(Object.keys(pack.files).sort()).toEqual([...Object.keys(original.files), 'files/' + gif].sort());
      expect(pack.files['files/' + gif]).not.toBeInstanceOf(File);
      expect(pack.files['files/' + gif].type).toBe('image/gif');
      expect(await pack.files['files/' + gif].text()).toBe('GIF89a');
      for (const key of ['999991', '999992']) {
        expect(byId(key).loadWebPackage).toBeUndefined();
        expect(byId(key).importNote).toContain('静态封面');
      }
      pins.delete('fixture-js');
      const modified = await scan();
      expect(modified.items.find(i => i.workshopId === id)).toBeUndefined();
      expect(modified.items.find(i => i.workshopId === presetId)?.loadWebPackage).toBeUndefined();
    } finally { digest.mockRestore(); }
  });

  it.each(['handle', 'files'])('resolves presets against the picked projects and keeps sidecar media out of playback (%s)', async mode => {
    const baseId = '2981249186', webId = '893418273', missingId = '884307090';
    const projects = {
      '3113976001': { project: { title: 'cool galaxy', dependency: baseId, preset: { color: '0 0 0' } }, assets: {} },
      '3035399242': { project: { title: 'Tealted', dependency: baseId, preset: { color: '0 0 1', speed: 0.2, alignmentfliph: true } }, assets: {} },
      '2815886475': { project: { title: '电摇', dependency: webId, preset: { backgroundimagef: 'files/side.gif' } }, assets: { 'side.gif': 'GIF89a' } },
      '2633883145': { project: { title: 'Landscape', dependency: missingId, preset: { image: 'files/side.png' } }, assets: { 'side.png': 'PNG' } },
      '2666666666': { project: { title: 'External', dependency: baseId, preset: { custom: 'files/side.png' } }, assets: {} },
      [baseId]: { project: { title: 'Parent', file: 'custom.json', type: 'scene', general: { properties: {
        speed: { type: 'slider', min: 0, max: 1, value: 0.1 }, color: { type: 'color', value: '1 1 1' }, custom: { type: 'file', value: '' },
      } } }, assets: { 'custom.pkg': 'PKG' } },
      [webId]: { project: { title: 'Audio Visualizer', file: 'index.html', type: 'web' }, assets: { 'index.html': 'HTML' } },
    };
    const files = [], directories: Record<string, FileSystemDirectoryHandle> = {};
    for (const [id, { project, assets }] of Object.entries(projects)) {
      const handles: Record<string, unknown> = {};
      for (const [name, value] of Object.entries({ ...assets, 'project.json': JSON.stringify(project), 'preview.gif': 'GIF89a' })) {
        const type = name.endsWith('.gif') ? 'image/gif' : 'application/octet-stream';
        handles[name] = makeFileHandle(name, value, type);
        const file = new File([value], name, { type });
        Object.defineProperty(file, 'webkitRelativePath', { value: `431960/${id}/${name}` });
        files.push(file);
      }
      directories[id] = makeDirHandle(id, handles);
    }
    const res = mode === 'handle' ? await scanDirectoryHandle(makeDirHandle('431960', directories)) : await scanFileList(files);
    const byId = (id: string) => res.items.find(item => item.workshopId === id)!;
    const teal = byId('3035399242');
    expect(teal).toMatchObject({ title: 'Tealted', dependencyId: baseId, scenePackage: true });
    expect(await (await teal.loadPrimary())!.blob.text()).toBe('PKG');
    expect(teal.importNote).toContain('翻转');
    const merged = JSON.parse(teal.projectJson!);
    expect(merged.file).toBe('custom.json');
    expect(merged.general.properties.speed).toEqual({ type: 'slider', min: 0, max: 1, value: 0.2 });
    expect(merged.general.properties.color.value).toBe('0 0 1');
    expect(JSON.parse(byId('3113976001').projectJson!).general.properties.speed.value).toBe(0.1);
    expect(JSON.parse(byId(baseId).projectJson!).general.properties.color.value).toBe('1 1 1');
    for (const [id, note] of [['2815886475', '网页'], ['2633883145', '选择范围'], ['2666666666', '包外素材']]) {
      const item = byId(id);
      expect(item.importNote).toContain(note);
      expect(item.kind).toBe('scene');
      expect(await item.loadPrimary()).toBeNull();
      expect((await item.loadPreview())?.type).toBe('image/gif');
    }
  });
});
