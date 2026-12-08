import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

async function checkPointer(page, frameElement, sandbox) {
  const box = await frameElement.boundingBox();
  assert.ok(box?.width && box?.height);
  for (const [u, v] of [[0.2, 0.3], [0.8, 0.7]]) {
    await page.mouse.move(box.x + box.width * u, box.y + box.height * v);
    await sandbox.waitForFunction(([u, v]) => {
      const p = window.__pointerStats?.();
      return p?.has && !p.leftDown && Math.abs(p.normalized.u - u) < 0.005 && Math.abs(p.normalized.v - v) < 0.005;
    }, [u, v]);
  }
}

function writeScaleFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'margin-scale-fixture-'));
  const project = { title: 'Audio scale', workshopid: '770001', type: 'scene', file: 'scene.json',
    general: { supportsaudioprocessing: true } };
  const layer = { id: 1, name: 'Meter', text: 'Meter', font: 'systemfont_arial', pointsize: 16,
    origin: '160 90 0', scale: { value: '1 1 1', script: `
      const frequency = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
      export function update() { return 1 + Math.max(...frequency.average); }
    ` } };
  const scene = Buffer.from(JSON.stringify({ version: 1, general: {
    orthogonalprojection: { width: 320, height: 180 },
  }, objects: [layer] }));
  const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
  const str = value => Buffer.concat([u32(Buffer.byteLength(value)), Buffer.from(value)]);
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  writeFileSync(join(dir, 'scene.pkg'), Buffer.concat([
    str('PKGV0002'), u32(1), str('scene.json'), u32(0), u32(scene.length), scene,
  ]));
  return dir;
}

const extension = resolve(process.env.SMOKE_EXT || 'dist');
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-audio-')), {
  channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const url = new URL('wallpaper.html', worker.url()).href;
  const receiver = await context.newPage();
  await receiver.goto(url);
  await receiver.locator('#dirInput').setInputFiles(writeScaleFixture());
  await receiver.getByRole('button', { name: '导入并使用' }).first().click();
  await receiver.frameLocator('#stageFrame').locator('.slot.on iframe.ready').waitFor({ state: 'attached' });
  const sandbox = receiver.frames().find(frame => frame.url().endsWith('/wallpaper-sandbox.html'));
  const scale = () => sandbox.evaluate(() => window.__sceneLayers.find(layer => layer.id === 1).scale);
  await checkPointer(receiver, receiver.locator('#stageFrame'), sandbox);
  assert.deepEqual(await scale(), [1, 1, 1]);
  await receiver.evaluate(() => {
    window.framesHeard = { count: 0, last: null };
    const channel = new BroadcastChannel('margin-wallpaper-audio');
    channel.onmessage = ({ data }) => {
      if (data) window.framesHeard.count++;
      window.framesHeard.last = data;
    };
  });
  const library = await context.newPage();
  await library.goto(url);
  const windowOpened = context.waitForEvent('page');
  await library.locator('#wallpaperAudioBtn').click();
  const sender = await windowOpened;
  await sender.waitForURL('**/wallpaper-audio.html');
  await sender.evaluate(() => {
    window.pickerMode = 'denied';
    window.AudioContext = class extends AudioContext {
      constructor(...options) { super(...options); window.latestAudioContext = this; }
    };
    const originalInterval = window.setInterval.bind(window);
    window.setInterval = (fn, delay, ...args) =>
      delay === 40 ? 0 : originalInterval(fn, delay, ...args);
    navigator.mediaDevices.getDisplayMedia = async () => {
      if (!navigator.userActivation.isActive) throw new Error('User activation lost before the picker');
      if (window.pickerMode === 'denied') throw new DOMException('cancelled', 'NotAllowedError');
      if (window.pickerMode === 'no-audio') return new MediaStream();
      if (window.pickerMode === 'pending') return new Promise(resolve => { window.finishPending = resolve; });
      const audio = new AudioContext();
      const stream = audio.createMediaStreamDestination();
      const oscillator = audio.createOscillator();
      const sides = audio.createChannelMerger(2);
      oscillator.frequency.value = 440;
      oscillator.connect(sides, 0, 0);
      sides.connect(stream);
      oscillator.start();
      await audio.resume();
      window.silenceTone = () => oscillator.disconnect();
      window.switchSide = () => { oscillator.disconnect(); oscillator.connect(sides, 0, 1); };
      window.captureTrack = stream.stream.getAudioTracks()[0];
      window.toneContext = audio;
      return stream.stream;
    };
  });
  const button = sender.locator('#wallpaperAudioBtn');
  for (const [mode, hint] of [['denied', '未获音频共享授权'], ['no-audio', '所选来源没有音频']]) {
    await sender.evaluate(value => { window.pickerMode = value; }, mode);
    await button.click();
    await sender.waitForFunction(hint => document.querySelector('#status').textContent.includes(hint), hint);
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
    assert.equal(await button.isEnabled(), true);
  }
  for (const cancel of ['button', 'pagehide']) {
    await sender.evaluate(() => { window.finishPending = null; window.pickerMode = 'pending'; });
    await button.click();
    await sender.waitForFunction(() => typeof window.finishPending === 'function');
    if (cancel === 'button') await button.click();
    else await sender.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await sender.waitForFunction(() => document.querySelector('#wallpaperAudioBtn').textContent === '连接壁纸音频');
    assert.equal(await receiver.evaluate(() =>
      navigator.locks.request('margin-wallpaper-audio', { ifAvailable: true }, lock => !!lock)), true);
    // A late grant must release every track without starting a replacement capture.
    await sender.evaluate(async () => {
      const ac = new AudioContext();
      const stream = ac.createMediaStreamDestination().stream;
      window.lateTrack = stream.getAudioTracks()[0];
      window.finishPending(stream);
      await ac.close();
    });
    await sender.waitForFunction(() => window.lateTrack.readyState === 'ended');
  }
  console.log('PASS pending picker releases ownership on cancellation or pagehide and discards a late grant');
  await sender.evaluate(() => { window.pickerMode = 'tone'; });
  await button.click();
  await sender.waitForFunction(() => document.querySelector('#wallpaperAudioBtn').ariaPressed === 'true');
  await library.waitForFunction(() => document.querySelector('#wallpaperAudioBtn').ariaPressed === 'true', null, { polling: 100 });
  await library.close();
  await receiver.bringToFront();
  const expectTone = side => receiver.waitForFunction(side => {
    const { count, last } = window.framesHeard;
    if (count < 3 || last?.length !== 128) return false;
    const peak = start => Math.max(...last.slice(start, start + 64));
    return peak(side * 64) > 0.15 && peak((1 - side) * 64) < 0.02;
  }, side);
  await expectTone(0);
  await sandbox.waitForFunction(() => window.__sceneLayers.find(layer => layer.id === 1).scale[0] > 1.01);
  const [x, y, z] = await scale();
  assert.equal(x, y);
  assert.equal(x, z);
  assert.equal(await sender.locator('#wallpaperAudioState').textContent(), '正在接收声音');
  await sender.evaluate(() => window.latestAudioContext.suspend());
  await receiver.waitForFunction(() => window.framesHeard.last === null);
  await sender.bringToFront();
  await sender.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expectTone(0);
  assert.equal(await sender.evaluate(() => window.captureTrack.readyState), 'live');
  console.log('PASS suspended capture clears the spectrum and resumes on foreground without a new picker');
  await sender.evaluate(() => window.switchSide());
  await expectTone(1);
  const reopened = await context.newPage();
  await reopened.goto(url);
  await reopened.waitForFunction(() => document.querySelector('#wallpaperAudioBtn').ariaPressed === 'true');
  await expectTone(1);

  await sender.evaluate(() => window.silenceTone());
  await sandbox.waitForFunction(() => window.__sceneLayers.find(layer => layer.id === 1).scale[0] === 1);
  console.log('PASS author scale script returns a number and all three axes follow sound and silence');
  await sender.waitForFunction(() => document.querySelector('#wallpaperAudioState').textContent === '等待音源播放');
  await sender.evaluate(() => window.captureTrack.dispatchEvent(new Event('ended')));
  await receiver.waitForFunction(() => window.framesHeard.last === null);
  assert.equal(await button.getAttribute('aria-pressed'), 'false');
  assert.equal(await sender.evaluate(() => window.captureTrack.readyState), 'ended');
  assert.equal(await sender.locator('#wallpaperAudioState').isHidden(), true);
  await sender.evaluate(() => window.toneContext.close());
  await button.click();
  await expectTone(0);
  await reopened.locator('#wallpaperAudioBtn').click();
  await sender.waitForFunction(() => window.captureTrack.readyState === 'ended');
  await receiver.waitForFunction(() => window.framesHeard.last === null);
  await sender.evaluate(() => window.toneContext.close());
  await reopened.close();
  console.log('PASS closing the library keeps live stereo, reopening it can stop the capture');
  await installMocks(context);
  await worker.evaluate(async () => {
    const key = 'margin:settings';
    const settings = (await chrome.storage.local.get(key))[key];
    await chrome.storage.local.set({ [key]: { ...settings, intro: false } });
  });
  await receiver.goto('https://www.bilibili.com/');
  const homeFrame = receiver.locator('iframe.bg-wall');
  await homeFrame.contentFrame().locator('.slot.on iframe.ready').waitFor({ state: 'attached' });
  const homeScene = receiver.frames().find(frame => frame.url().endsWith('/wallpaper-sandbox.html'));
  await checkPointer(receiver, homeFrame, homeScene);
  const position = () => homeScene.evaluate(() => window.__pointerStats().normalized);
  const last = await position();
  await receiver.mouse.move(-5, -5);
  await receiver.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await position(), last);
  await receiver.evaluate(() => {
    const onState = ({ data }) => {
      if (data?.margin === 'wp-state' && data.reason === 'reduced-motion') {
        removeEventListener('message', onState);
        window.pausedScene = true;
      }
    };
    addEventListener('message', onState);
  });
  await receiver.emulateMedia({ reducedMotion: 'reduce' });
  await receiver.waitForFunction(() => window.pausedScene);
  await receiver.mouse.move(20, 30);
  await receiver.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await position(), last);
  console.log('PASS manager and home forward scene hover coordinates, retain position on exit and suspend on reduced motion');
} finally {
  await context.close();
}
