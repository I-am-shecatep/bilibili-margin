import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/live-wallpaper');
mkdirSync(out, { recursive: true });

// 生成一个 2 秒 640x360 VP9-in-MP4（开源 Chromium 无专有编码器也能原生硬解，且为标准 ftyp MP4）
const fixtureDir = mkdtempSync(join(tmpdir(), 'margin-wp-fixture-'));
const sampleMp4 = join(fixtureDir, 'sample-live-wallpaper.mp4');
execFileSync('ffmpeg', [
  '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=2,hue=H=2*PI*t/2',
  '-c:v', 'libvpx-vp9', '-b:v', '400k', '-deadline', 'realtime', '-cpu-used', '8',
  '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', sampleMp4,
], { stdio: 'ignore' });

function concatBytes(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const res = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { res.set(p, off); off += p.length; }
  return res;
}
const i32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); return b; };
const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
const sizedStr = (s) => { const r = new TextEncoder().encode(s); return concatBytes(i32(r.length), r); };
const nstr = (s) => concatBytes(new TextEncoder().encode(s), new Uint8Array([0]));

const mp4Bytes = new Uint8Array(readFileSync(sampleMp4));
const tex = concatBytes(
  nstr('TEXV0005'), nstr('TEXI0001'),
  i32(0), i32(0x20), i32(640), i32(360), i32(640), i32(360), u32(0),
  nstr('TEXB0004'), i32(1), i32(-1), i32(1), i32(1), i32(640), i32(360),
  i32(0), i32(0), i32(mp4Bytes.length), mp4Bytes,
);
const pkgBytes = concatBytes(
  sizedStr('PKGV0002'), i32(1),
  sizedStr('materials/scene_bg.tex'), u32(0), u32(tex.length),
  tex,
);
const steamRoot = join(fixtureDir, '431960');
const steamItem = join(steamRoot, '2876797752');
mkdirSync(steamItem, { recursive: true });
writeFileSync(join(steamItem, 'project.json'), JSON.stringify({
  title: 'Steam 测试动态场景',
  type: 'scene',
  file: 'scene.json',
  workshopid: '2876797752',
  schemecolor: '0.15 0.55 0.92',
}));
writeFileSync(join(steamItem, 'scene.pkg'), pkgBytes);

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-live-wp-')), {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1440, height: 960 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

const errors = [];
try {
  await installMocks(ctx);
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const extId = new URL(worker.url()).host;
  await worker.evaluate(() => chrome.storage.local.set({
    'margin:settings': { intro: false, theme: 'dark', bg: { mode: 'off', intensity: 0.65 }, weather: false, footprint: false },
  }));

  const page = ctx.pages()[0];
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));

  // 1) 打开动态壁纸库，上传本地 MP4 并核验实时预览与缩略图
  const managerUrl = `chrome-extension://${extId}/wallpaper.html`;
  await page.goto(managerUrl);
  await page.locator('#fileInput').setInputFiles(sampleMp4);
  await page.locator('#libGrid .wcard').first().waitFor();
  assert.match(await page.locator('#libGrid .wcard .wtitle').first().textContent(), /sample-live-wallpaper/);
  assert.equal(await page.locator('#libGrid .wcard').first().getAttribute('data-active'), 'true');
  // 核验视频自动截取的缩略图真实可见（非全透明空白 WebP）
  await page.locator('#libGrid .wcard .wthumb img').first().waitFor();
  const thumbOpaque = await page.locator('#libGrid .wcard .wthumb img').first().evaluate((img) => {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return false;
    const c = document.createElement('canvas');
    c.width = 16; c.height = 16;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let nonZeroRgb = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] >= 128 && (data[i] + data[i + 1] + data[i + 2]) > 0) nonZeroRgb++;
    }
    return nonZeroRgb > 32;
  });
  assert.equal(thumbOpaque, true, 'video thumbnail must render real decoded pixels');
  // 核验页内 stage iframe 的 <video> 正在硬解播放
  const stageInManager = page.frameLocator('#stageFrame');
  await stageInManager.locator('video').first().waitFor();
  await page.waitForFunction(() => {
    const f = document.querySelector('#stageFrame');
    const v = f?.contentDocument?.querySelector('video');
    return !!v && v.readyState >= 2 && v.videoWidth === 640 && !v.paused;
  });
  console.log('PASS manager imports local MP4 and plays live in zero-copy stage iframe');

  // A terminal error after the first decoded frame must not leave a detached "playing" slot.
  const preview = page.frames().find(frame => frame.url().endsWith('/wallpaper-stage.html'));
  await preview.locator('video').evaluate(video => {
    window.retryLoadStarted = false;
    video.addEventListener('loadstart', () => { window.retryLoadStarted = true; }, {once:true});
    Object.defineProperty(video, 'error', {configurable:true, value:{code:2}});
    video.dispatchEvent(new Event('error'));
    delete video.error;
  });
  await preview.waitForFunction(() => window.retryLoadStarted && document.querySelector('video')?.currentTime > 0.05);
  const activeId = await preview.locator('.slot.on').getAttribute('data-wp-id');
  await preview.locator('video').evaluate(video => { video.src = 'data:video/mp4;base64,AAAA'; });
  await preview.locator('video').waitFor({state:'detached'});
  const failedVideo = page.locator('#libGrid .wcard[data-id="' + activeId + '"]');
  await failedVideo.locator('.wbadge').getByText('无法播放').waitFor();
  await failedVideo.locator('.wthumb').click();
  await page.waitForFunction(async id => {
    const revision = (await chrome.storage.local.get('margin:wallpaper-rev'))['margin:wallpaper-rev'];
    return revision.replacedId === id;
  }, activeId);
  await preview.waitForFunction(() => document.querySelector('video')?.currentTime > 0.05, null, {timeout:5000});
  console.log('PASS reselecting the same wallpaper recovers after a runtime media error');

  // 2) 通过文件夹扫描导入 Steam 431960 scene.pkg（内嵌 TEXB0004 MP4），验证解包与提取
  await page.locator('#dirInput').setInputFiles(steamRoot);
  await page.locator('#scanSection .wcard').first().waitFor();
  assert.match(await page.locator('#scanSection .wcard .wtitle').first().textContent(), /Steam 测试动态场景/);
  await page.locator('#scanSection .wcard button', { hasText: '导入并使用' }).first().click();
  await page.locator('#libGrid .wcard').nth(1).waitFor();
  const activeCard = page.locator('#libGrid .wcard[data-active="true"]');
  assert.match(await activeCard.locator('.wbadge').textContent(), /Scene 视频/);
  console.log('PASS Steam 431960 directory scan unpacks scene.pkg TEXB0004 embedded MP4');

  // 3) 开启模糊度 8px、适配 contain、倍速 1.25x、开启随壁纸取色
  await page.locator('[role="radiogroup"][aria-label="画面适配"] [role="radio"]', { hasText: '完整显示' }).click();
  await page.locator('[role="radiogroup"][aria-label="播放速度"] [role="radio"]', { hasText: '1.25×' }).click();
  await page.locator('[role="radiogroup"][aria-label="壁纸动态取色"] [role="radio"]', { hasText: '联动主题色' }).click();
  await page.locator('input[type="range"][aria-label="背景模糊度"]').evaluate((el) => {
    el.value = '8';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, 'manager-dark.png') });
  // 也抓取浅色纸面主题截图做视觉核验，拍完切回暗色继续原有用例
  await page.locator('#themeToggleBtn').click();
  await page.waitForTimeout(220);
  await page.screenshot({ path: join(out, 'manager-light.png') });
  await page.locator('#themeToggleBtn').click();
  await page.waitForTimeout(220);

  // 375px 移动端零横向溢出检查
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(150);
  const overflow375 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow375 <= 1, `manager 375px horizontal overflow: ${overflow375}`);
  await page.screenshot({ path: join(out, 'manager-375.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  console.log('PASS manager controls, dynamic accent, and 375px zero-overflow layout');

  // 4) 打开 B 站首页，验证零拷贝 stage iframe 挂载、模糊/倍速/取色生效、减少动画暂停
  await page.goto('https://www.bilibili.com/');
  const root = page.locator('#margin-root');
  await root.locator('.bg[data-mode="wallpaper"] iframe.bg-wall').waitFor();
  const bgFrame = page.frames().find((f) => f.url().endsWith('/wallpaper-stage.html'));
  assert.ok(bgFrame, 'expected wallpaper-stage.html frame on Bilibili home');
  await bgFrame.waitForFunction(() => {
    const v = document.querySelector('video');
    return !!v && v.readyState >= 2 && v.videoWidth === 640 && !v.paused && Math.abs(v.playbackRate - 1.25) < 0.01;
  });
  const stageStyle = await bgFrame.evaluate(() => {
    const s = getComputedStyle(document.querySelector('video'));
    return { filter: s.filter, objectFit: s.objectFit };
  });
  assert.match(stageStyle.filter, /blur\(8px\)/);
  assert.equal(stageStyle.objectFit, 'contain');

  const accentPrimary = await page.evaluate(() => document.documentElement.style.getPropertyValue('--margin-primary'));
  assert.match(accentPrimary, /^#[0-9a-f]{6}$/i, `expected extracted wallpaper accent, got ${accentPrimary}`);
  await page.screenshot({ path: join(out, 'home-wallpaper-dark.png') });
  console.log(`PASS Bilibili Home mounts zero-copy wallpaper stage (blur=8px, fit=contain, rate=1.25x, accent=${accentPrimary})`);

  // 5) 验证设置面板显示「动态壁纸」和「随壁纸」与摘要计数
  await root.locator('.hd-settings').click();
  const dlg = page.getByRole('dialog', { name: '设置', exact: true });
  await dlg.getByRole('tab', { name: '外观', exact: true }).click();
  await dlg.locator('.sd-head').filter({ hasText: '动态壁纸与 Steam 431960' }).waitFor();
  assert.match(await dlg.locator('.sd-head').filter({ hasText: '动态壁纸与 Steam 431960' }).textContent(), /2 项/);
  await page.keyboard.press('Escape');

  // 6) 开启减少动画后壁纸视频立即暂停
  await worker.evaluate(async () => {
    const k = 'margin:settings';
    const cur = (await chrome.storage.local.get(k))[k];
    await chrome.storage.local.set({ [k]: { ...cur, reduceMotion: true } });
  });
  await bgFrame.waitForFunction(() => document.querySelector('video')?.paused === true);
  console.log('PASS reducedMotion immediately pauses wallpaper video');

  // A video layer in an audio-responsive composition must never replace the project.
  const compoundId = '2876797753';
  const compoundDir = join(fixtureDir, compoundId);
  mkdirSync(compoundDir);
  writeFileSync(join(compoundDir, 'project.json'), JSON.stringify({
    title: '音频响应场景', type: 'scene', file: 'scene.json', workshopid: compoundId,
    preview: 'preview.gif', general: { supportsaudioprocessing: true },
  }));
  const scene = new TextEncoder().encode('{"objects":[]}');
  const composition = concatBytes(sizedStr('PKGV0002'), i32(2),
    sizedStr('scene.json'), u32(0), u32(scene.length),
    sizedStr('layer.mp4'), u32(scene.length), u32(mp4Bytes.length), scene, mp4Bytes);
  writeFileSync(join(compoundDir, 'scene.pkg'), composition);
  writeFileSync(join(compoundDir, 'preview.gif'), Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'));
  await page.goto(managerUrl);
  await page.locator('#dirInput').setInputFiles(compoundDir);
  await page.locator('#scanSection .wcard button', { hasText: '仅加入' }).click();
  const compoundCard = page.locator('#libGrid .wcard[data-id="we-' + compoundId + '"]');
  await compoundCard.waitFor();
  assert.match(await compoundCard.locator('.wbadge').textContent(), /Scene 场景/);
  const record = await page.evaluate(async id => {
    const get = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await get(indexedDB.open('margin-wallpapers'));
    try {
      const media = await get(db.transaction('media').objectStore('media').get('we-' + id));
      return { bytes: media.scenePkg.size, poster: media.blob.type };
    } finally { db.close(); }
  }, compoundId);
  assert.equal(record.bytes, composition.length);
  assert.match(record.poster, /^image\/(webp|png)$/);
  console.log('PASS audio-responsive composition preserves the full package and author preview');

  // The same two-frame GIF has different semantics as a project cover and as original media.
  const presentedType = image => image.evaluate(async img => (await (await fetch(img.src)).blob()).type);
  const coverDir = join(fixtureDir, '2876797754');
  mkdirSync(coverDir);
  const gif = Buffer.from('R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBFAABACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7', 'base64');
  writeFileSync(join(coverDir, 'preview.gif'), gif);
  writeFileSync(join(coverDir, 'project.json'), JSON.stringify({
    title: '只有动封面的场景', type: 'scene', file: 'scene.json', workshopid: '2876797754', preview: 'preview.gif',
  }));
  await page.locator('#dirInput').setInputFiles(coverDir);
  const scanCard = page.locator('#scanSection .wcard').filter({ hasText: '只有动封面的场景' });
  await scanCard.scrollIntoViewIfNeeded();
  assert.match(await presentedType(scanCard.locator('.wthumb img')), /^image\/(webp|png)$/);
  await scanCard.getByRole('button', { name: '导入并使用' }).click();
  const stage = page.frameLocator('#stageFrame');
  const still = stage.locator('.slot.on[data-wp-id="we-2876797754"][data-scene-state="preview"] img');
  await still.waitFor();
  const libraryCover = page.locator('#libGrid .wcard[data-id="we-2876797754"]');
  await libraryCover.scrollIntoViewIfNeeded();
  assert.match(await presentedType(libraryCover.locator('.wthumb img')), /^image\/(webp|png)$/);
  assert.match(await presentedType(still), /^image\/(webp|png)$/);
  assert.equal(await still.evaluate(img => getComputedStyle(img).animationName), 'none');
  // Older imports promoted preview.gif to image media and discarded its scene provenance.
  await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('margin-wallpapers');
      open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('meta', 'readwrite'), store = tx.objectStore('meta');
        const lookup = store.get('we-2876797754');
        lookup.onsuccess = () => {
          const meta = lookup.result;
          delete meta.sceneSourceBytes;
          delete meta.previewOnly;
          store.put({ ...meta, kind: 'image', inRotation: false });
        };
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  });
  await page.reload();
  await page.locator('#dirInput').setInputFiles(coverDir);
  await page.locator('#scanSection').getByRole('button', { name: '应用', exact: true }).click();
  await still.waitFor();
  const repairedCard = page.locator('#libGrid .wcard[data-id="we-2876797754"]');
  assert.match(await repairedCard.locator('.wbadge').textContent(), /静态/);
  assert.equal(await repairedCard.getByRole('button', { name: '加入轮播' }).getAttribute('aria-pressed'), 'false');
  await repairedCard.locator('.wthumb').click();
  await page.waitForFunction(async () => {
    const revision = (await chrome.storage.local.get('margin:wallpaper-rev'))['margin:wallpaper-rev'];
    return revision.activeId === 'we-2876797754' && !revision.replacedId;
  });
  await page.locator('#fileInput').setInputFiles({ name: '原生.gif', mimeType: 'image/gif', buffer: gif });
  const rawCard = page.locator('#libGrid .wcard').filter({ has: page.getByRole('heading', { name: '原生', exact: true }) });
  await rawCard.scrollIntoViewIfNeeded();
  assert.equal(await presentedType(rawCard.locator('.wthumb img')), 'image/gif');
  const rawId = await rawCard.getAttribute('data-id');
  const rawGif = stage.locator('.slot.on[data-wp-id="' + rawId + '"] img').last();
  await rawGif.waitFor();
  assert.equal(await presentedType(rawGif), 'image/gif');
  console.log('PASS an animated project cover becomes a still backdrop while a native GIF keeps its frames');


  // Old installs may have stored just one video layer, even with a stale "has package" flag.
  // Use two imported records plus one unselected project and exercise both real picker APIs.
  const repairRoot = join(fixtureDir, 'repair', '431960');
  const missingId = '2876797755';
  const untouchedId = '2876797756';
  for (const id of [compoundId, missingId, untouchedId]) {
    const dir = join(repairRoot, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'project.json'), JSON.stringify({ title: '修复场景 ' + id, type: 'scene', file: 'scene.json', workshopid: id }));
    writeFileSync(join(dir, 'scene.pkg'), id === missingId ? 'broken' : composition);
  }
  await page.evaluate(async ({ id, copyId }) => {
    const db = await new Promise(resolve => { const r = indexedDB.open('margin-wallpapers'); r.onsuccess = () => resolve(r.result); });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['meta', 'media'], 'readwrite');
        const meta = tx.objectStore('meta');
        const lookup = meta.get('we-' + id);
        lookup.onsuccess = () => {
          const old = { ...lookup.result, id: 'we-' + copyId, workshopId: copyId, kind: 'scene-video',
            inRotation: false, addedAt: 42, hasScenePkg: true };
          meta.put(old);
          tx.objectStore('media').put({ id: old.id, blob: new Blob(['old layer'], { type: 'video/mp4' }) });
        };
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, { id: compoundId, copyId: missingId });

  const repairState = () => page.evaluate(async ({ id, existing, unselected }) => {
    const get = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const db = await get(indexedDB.open('margin-wallpapers'));
    try {
      const tx = db.transaction(['meta', 'media']);
      const meta = tx.objectStore('meta'), media = tx.objectStore('media');
      const [one, cached, good, absent, count] = await Promise.all([
        get(meta.get('we-' + id)), get(media.get('we-' + id)), get(media.get('we-' + existing)),
        get(meta.get('we-' + unselected)), get(meta.count()),
      ]);
      return { active: (await chrome.storage.local.get('margin:settings'))['margin:settings'].bg.wallpaperId,
        count, absent: !absent, rotate: one.inRotation, added: one.addedAt, kind: one.kind,
        oldMediaBytes: cached.blob?.size, pkgBytes: cached.scenePkg?.size, goodBytes: good.scenePkg.size,
        originalProject: good.projectJson };
    } finally { db.close(); }
  }, { id: missingId, existing: compoundId, unselected: untouchedId });
  const beforeRepair = await repairState();
  await page.reload();
  await page.locator('#dirInput').setInputFiles(repairRoot);
  const repair = page.getByRole('button', { name: '检查并修复已导入场景' });
  await repair.click();
  await page.getByText('已修复 0 项，保留 1 项，失败 1 项，可重试').waitFor();
  assert.deepEqual(await repairState(), beforeRepair);
  truncateSync(join(repairRoot, missingId, 'scene.pkg'), 256 * 1024 * 1024 + 1);
  await page.locator('#dirInput').setInputFiles(repairRoot);
  await repair.click();
  await page.getByText('已修复 0 项，保留 1 项，失败 1 项，可重试').waitFor();
  await page.getByText('查看失败原因').click();
  await page.getByText(/包大小.+超过实时场景上限/).waitFor();
  assert.deepEqual(await repairState(), beforeRepair);
  writeFileSync(join(repairRoot, missingId, 'scene.pkg'), composition);
  await page.locator('#dirInput').setInputFiles(repairRoot);
  await repair.waitFor();
  // Stop during the bounded header read. The old media and flags must stay intact.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      if (this.size === 65536) await new Promise(resolve => setTimeout(resolve, 400));
      return read.call(this);
    };
    window.undoRepairDelay = () => { Blob.prototype.arrayBuffer = read; };
  });
  await repair.click();
  await page.getByRole('button', { name: '停止修复' }).click();
  await page.getByText(/已停止。已修复 0 项/).waitFor();
  assert.deepEqual(await repairState(), beforeRepair);
  await page.evaluate(() => window.undoRepairDelay());
  await repair.click();
  await page.getByText('已修复 1 项，保留 1 项').waitFor();
  const fixed = await repairState();
  assert.equal(fixed.pkgBytes, composition.byteLength);
  assert.deepEqual({ ...fixed, oldMediaBytes: beforeRepair.oldMediaBytes, pkgBytes: beforeRepair.pkgBytes, kind: beforeRepair.kind }, beforeRepair);
  assert.equal(fixed.kind, 'scene-image');
  assert.equal(fixed.active, rawId);
  assert.equal(fixed.rotate, false);
  assert.equal(fixed.absent, true);
  await repair.click();
  await page.getByText('已修复 0 项，保留 2 项').waitFor();

  // Route the native picker through an actual origin-private FileSystemDirectoryHandle,
  // and truncate the old media record as in pre-fix installs.
  await page.evaluate(async ({ id, pkg }) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('431960', { create: true });
    const dir = await root.getDirectoryHandle(id, { create: true });
    for (const [name, bytes] of [
      ['project.json', JSON.stringify({ title: '原场景', type: 'scene', file: 'scene.json', workshopid: id })],
      ['scene.pkg', Uint8Array.from(atob(pkg), ch => ch.charCodeAt(0))],
    ]) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(bytes); await w.close();
    }
    window.showDirectoryPicker = async () => root;
    const db = await new Promise(resolve => { const r = indexedDB.open('margin-wallpapers'); r.onsuccess = () => resolve(r.result); });
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('media', 'readwrite');
        tx.objectStore('media').put({ id: 'we-' + id });
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, { id: missingId, pkg: Buffer.from(composition).toString('base64') });
  await page.locator('#scanBtn').click();
  await page.locator('#scanCount').getByText('1 / 1 项').waitFor();
  await repair.click();
  await page.getByText('已修复 1 项，保留 0 项').waitFor();
  assert.deepEqual(await repairState(), fixed);
  // Delete while disk I/O is in flight; the final read/write transaction must not resurrect it.
  await page.evaluate(async id => {
    const db = await new Promise(resolve => { const r = indexedDB.open('margin-wallpapers'); r.onsuccess = () => resolve(r.result); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('media', 'readwrite');
      tx.objectStore('media').delete('we-' + id);
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    db.close();
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      if (this.size === 65536) {
        Blob.prototype.arrayBuffer = read;
        await new Promise(resolve => { window.releaseRepair = resolve; });
      }
      return read.call(this);
    };
  }, missingId);
  await repair.click();
  await page.waitForFunction(() => typeof window.releaseRepair === 'function');
  await page.locator('#libGrid .wcard[data-id="we-' + missingId + '"]').getByRole('button', { name: '删除' }).click();
  await page.evaluate(() => window.releaseRepair());
  await page.getByText('已修复 0 项，保留 1 项').waitFor();
  await page.reload();
  assert.equal(await page.locator('#libGrid .wcard[data-id="we-' + missingId + '"]').count(), 0);
  console.log('PASS both scans repair only missing Scene packages, preserve selection, rotation and intact originals, and handle errors, cancellation and retry');

  // Exercise the capture pipeline without interacting with the OS sharing picker.
  await page.evaluate(() => {
    const channel = new BroadcastChannel('margin-wallpaper-audio');
    let track;
    channel.onmessage = ({ data }) => {
      if (data instanceof Float32Array && data.length === 128 && Math.max(...data) > 0.1) {
        document.body.dataset.heardWallpaperTone = 'true';
      } else if (data === null && track?.readyState === 'ended') {
        document.body.dataset.wallpaperAudioStopped = 'true';
        channel.close();
      }
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const context = new AudioContext();
      const output = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      tone.connect(output);
      tone.start();
      track = output.stream.getAudioTracks()[0];
      await context.resume();
      return output.stream;
    };
  });
  const audioButton = page.locator('#wallpaperAudioBtn');
  await audioButton.click();
  await page.waitForFunction(() => document.body.dataset.heardWallpaperTone === 'true');
  await audioButton.click();
  await page.waitForFunction(() => document.body.dataset.wallpaperAudioStopped === 'true');
  assert.equal(await audioButton.getAttribute('aria-pressed'), 'false');
  console.log('PASS shared audio produces live frequency bands and disconnect releases the track');

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('ALL LIVE WALLPAPER E2E CHECKS PASSED');
} finally {
  await ctx.close();
}
