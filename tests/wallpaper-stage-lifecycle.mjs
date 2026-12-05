import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-stage-')), {
  channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: [`--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
});
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = context.pages()[0];
  await context.addInitScript(() => {
    window.sceneLoads = [];
    window.metaReads = 0;
    window.mediaReads = 0;
    const read = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'meta') window.metaReads++;
      if (this.name === 'media') window.mediaReads++;
      return read.call(this, key);
    };
    window.addEventListener('message', ({ data }) => {
      if (data?.margin === 'wwgl-load') parent.postMessage({ observedLoad: data.run }, '*');
      if (data?.observedLoad) window.sceneLoads.push(data.observedLoad);
    });
  });
  await page.goto(new URL('wallpaper-stage.html', worker.url()).href);
  await page.evaluate(async () => {
    const open = indexedDB.open('margin-wallpapers', 2);
    open.onupgradeneeded = () => {
      for (const key of ['meta', 'media', 'dirs']) open.result.createObjectStore(key, { keyPath: 'id' });
    };
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const canvas = document.createElement('canvas');
    const poster = await new Promise(resolve => canvas.toBlob(resolve));
    const number = n => { const raw = new DataView(new ArrayBuffer(4)); raw.setUint32(0, n, true); return raw; };
    const field = value => [number(new TextEncoder().encode(value).length), value];
    window.writeProject = async name => {
      const scene = JSON.stringify({ version: 1, general: { orthogonalprojection: { width: 160, height: 90 } },
        objects: [{ id: 1, name, text: name, font: 'systemfont_arial', pointsize: 14, origin: '80 45 0' }] });
      const scenePkg = new Blob([...field('PKGV0002'), number(1), ...field('scene.json'), number(0), number(scene.length), scene]);
      const tx = db.transaction(['media', 'meta'], 'readwrite');
      tx.objectStore('meta').put({ id: 'stage-fixture', title: name, kind: 'scene-image', mime: 'image/png',
        source: 'folder', hasScenePkg: true, sceneSourceBytes: scenePkg.size, size: scenePkg.size, addedAt: 1, inRotation: true });
      tx.objectStore('media').put({ id: 'stage-fixture', scenePkg, blob: poster,
        projectJson: JSON.stringify({ title: name, type: 'scene', file: 'scene.json' }) });
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    };
    window.writeBrokenImage = async () => {
      const tx = db.transaction(['media', 'meta'], 'readwrite');
      tx.objectStore('meta').put({ id: 'broken', title: 'Broken image', kind: 'image', mime: 'image/png',
        source: 'upload', size: 5, addedAt: 2, inRotation: true });
      tx.objectStore('media').put({ id: 'broken', blob: new Blob(['wrong'], { type: 'image/png' }) });
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    };
    window.configureStage = (rotate, id = 'stage-fixture') => dispatchEvent(new MessageEvent('message', { origin: location.origin, source: window,
      data: { margin: 'wp-config', config: { wallpaperId: id, rotate, fit: 'cover', rate: 1 } } }));
    await window.writeProject('first');
    window.configureStage('off');
  });
  const ready = async name => {
    await page.locator('.slot.on[data-scene-state="webgl"] iframe.ready').waitFor({ state: 'attached' });
    const frame = page.frames().find(f => f.url().endsWith('/wallpaper-sandbox.html'));
    await frame.waitForFunction(name => window.__sceneLayers?.some(layer => layer.name === name), name);
  };
  await ready('first');
  await page.evaluate(() => {
    const source = document.querySelector('iframe.ready').contentWindow;
    dispatchEvent(new MessageEvent('message', { source, data: { margin: 'wwgl-error', run: window.sceneLoads.at(-1) } }));
  });
  await page.locator('.slot.on[data-scene-state="preview"]').waitFor();
  await page.evaluate(() => {
    window.configureStage('off');
    postMessage({ margin: 'wp-reload' }, location.origin);
  });
  await ready('first');
  assert.equal(await page.evaluate(() => window.sceneLoads.length), 2);
  await page.evaluate(async () => {
    await window.writeProject('replacement');
    // The repeated settings event must not invalidate a same-ID replacement already being read.
    const follow = changes => {
      if (!changes['margin:wallpaper-rev']) return;
      chrome.storage.onChanged.removeListener(follow);
      window.configureStage('5m');
    };
    chrome.storage.onChanged.addListener(follow);
    await chrome.storage.local.set({ 'margin:wallpaper-rev': { activeId: 'stage-fixture', replacedId: 'stage-fixture', ts: Date.now() } });
  });
  await ready('replacement');
  const metaReads = await page.evaluate(async () => {
    const before = window.metaReads;
    const observer = new BroadcastChannel('margin-wallpaper');
    const delivered = new Promise(resolve => { observer.onmessage = resolve; });
    const bus = new BroadcastChannel('margin-wallpaper');
    bus.postMessage({ type: 'changed', activeId: 'stage-fixture', replacedId: 'stage-fixture' });
    await delivered;
    bus.close();
    observer.close();
    return before;
  });
  assert.equal(await page.evaluate(() => window.metaReads), metaReads);
  assert.equal(await page.evaluate(() => window.sceneLoads.length), 3);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  assert.equal(await page.locator('.slot').count(), 0);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await ready('replacement');
  assert.equal(await page.evaluate(() => window.sceneLoads.length), 4);
  await page.evaluate(async () => {
    await window.writeBrokenImage();
    document.addEventListener('error', event => {
      if (event.target.closest?.('.slot')?.dataset.wpId === 'broken') window.brokenImageFailed = true;
    }, true);
    window.configureStage('off', 'broken');
  });
  await page.waitForFunction(() => window.brokenImageFailed);
  assert.equal(await page.locator('.slot').count(), 0, 'the previous artwork must clear when the selected image fails');
  const counts = await page.evaluate(() => {
    const before = { meta: window.metaReads, media: window.mediaReads };
    window.configureStage('off', 'broken');
    return before;
  });
  await page.waitForFunction(count => window.metaReads > count, counts.meta);
  assert.equal(await page.evaluate(() => window.mediaReads), counts.media, 'ordinary settings must not endlessly decode a broken asset');
  console.log('PASS broken-image cleanup, explicit retry, same-ID replacement racing settings, duplicate library notification and persisted page restore');
} finally {
  await context.close();
}
