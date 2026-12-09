import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from 'playwright/test';
import { installMocks } from './mocks.mjs';

const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/live-sc');
mkdirSync(out, { recursive: true });
const extension = resolve(process.env.SMOKE_EXT || 'dist');
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-live-sc-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: ['--no-sandbox', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  viewport: { width: 1440, height: 950 },
  locale: 'zh-CN',
});
const epoch = Math.floor(Date.now() / 1000);
const oldStart = epoch - 30 * 3600;
const html = (room, start, alias = 0) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>测试直播间 · 本场 SC 回看</title>
<style>
body{margin:0}.app-body{max-width:1280px;margin:16px auto;display:grid;grid-template-columns:minmax(0,1fr) var(--aside-width,300px);gap:16px}
#head-info-vm{padding:18px 20px 16px;margin-bottom:12px;border-radius:14px}.room-owner-username,.live-title{margin:0}
.live-title{margin:3px 0 0;font-size:21px;line-height:1.4}
#player-ctnr{height:596px;display:grid;place-items:center;color:#777;font-size:17px}
#aside-area-vm{display:flex;flex-direction:column;height:684px}
#rank-list-vm{height:128px;position:relative;z-index:0;color:var(--m-ink)}
.rank-list-ctnr{position:absolute;inset:0 0 auto;height:128px;box-sizing:border-box;padding:12px}.avatars{display:flex;justify-content:space-around;margin-top:40px}.avatar{display:grid;place-items:center;width:52px;height:52px;background:#49657f;border-radius:50%}
#chat-msg-bubble-vm{color:var(--m-ink);white-space:pre-wrap}
.chat-history-panel{height:calc(100% - 188px);flex:1;position:relative;z-index:9}
.chat-overlay-layer{position:absolute;inset:0 0 auto;z-index:10;pointer-events:none}
#welcome-area-bottom-vm{color:white;background:linear-gradient(90deg,#45678b,transparent);line-height:34px}
#chat-history-list{height:100%;box-sizing:border-box;overflow-y:scroll;transform:translateZ(0)}
.chat-item{padding:8px 0;border-bottom:1px solid var(--m-line)}
#pay-note-panel-vm:not(:empty){background:#993f52;padding:10px;color:white}
#chat-items{padding:10px;font-size:13px;color:var(--m-ink)}
#chat-control-panel-vm{padding:9px;flex:none;display:flex;gap:6px}textarea{flex:1;padding:6px}
</style><body><main class="app-body"><div>
<header id="head-info-vm"><p class="room-owner-username">映间测试直播</p><h1 class="live-title"><span class="text">本场 SC 回看 · 控制样例</span></h1></header>
<div id="player-ctnr">直播画面区域</div></div>
<aside id="aside-area-vm"><div id="rank-list-vm" class="rank-list-section"><div class="rank-list-ctnr">房间观众　｜　大航海<div class="avatars"><span class="avatar">榜 1</span><span class="avatar">榜 2</span><span class="avatar">榜 3</span></div></div></div><div id="chat-msg-bubble-vm"></div>
<div class="chat-history-panel"><div class="chat-overlay-layer"><div id="pay-note-panel-vm"></div><div id="welcome-area-bottom-vm">哈夫克红狼　来了</div></div><div id="chat-history-list"><div id="chat-items">${Array.from({length:60}, (_, i) => '<div class="chat-item">观众 ' + (i + 1) + '　今天的直播好精彩</div>').join('')}</div></div></div>
<div id="chat-control-panel-vm"><textarea aria-label="聊天输入"></textarea><button>发送</button></div></aside></main>
<script>
const pin = document.querySelector('#chat-msg-bubble-vm');
const control = document.querySelector('#chat-control-panel-vm');
const subscriptions = new Set(), watchers = new Set(), deletes = new Set();
const state = { baseInfoRoom: { roomID: ${room}, shortRoomID: ${alias}, liveTime: ${start}, liveStatus: 'LIVE' }, superChat: {superChatBlock: false} };
const store = { state, subscribe(cb) {subscriptions.add(cb); return () => subscriptions.delete(cb);},
  watch(read, cb) { watchers.add(cb); return () => watchers.delete(cb); } };
control.__vue__ = {$store: store};
const runtime = () => ({A: {superChatMessageDelete: 'superChatMessageDelete'}, x: {on(event, cb) { deletes.add(cb); }}});
runtime.m = {55945: function() { return ['SuperChat', 'superChatMessageDelete', 'superChatEntrance']; }};
window.webpackChunklive_room = [];
window.webpackChunklive_room.push = ([ids, , callback]) => { if (ids.length) callback(runtime); };
function mutation(type, payload) { for (const cb of subscriptions) cb({type, payload}, state); }
window.scFixture = {
  counts: () => [subscriptions.size, deletes.size],
  receive(items) {
    mutation('superChat/SET_SUPER_CHAT_LIST_BATCH', {items});
    const last = items.at(-1);
    if (!last || last.show !== true || state.superChat.superChatBlock) return;
    pin.textContent = last.message;
    const id = last.id;
    pin.dataset.id = id;
    if (last.time) setTimeout(() => {
      mutation('superChat/FILTER_TIME_OUT_LIST', {list: [last]});
      if (pin.dataset.id === String(id)) pin.textContent = '';
    }, last.time * 1000);
  },
  prefill(items) { mutation('superChat/SET_PRE_SUPER_CHAT_LIST', {items}); },
  moderated(ids) {
    for (const cb of deletes) cb({roomid: state.baseInfoRoom.roomID, data: {ids}});
    if (ids.map(String).includes(pin.dataset.id)) pin.textContent = '';
  },
  block(blocked) {state.superChat.superChatBlock = blocked;},
  status(liveStatus, liveTime) { Object.assign(state.baseInfoRoom, {liveStatus, liveTime}); for (const cb of watchers) cb(); }
};
</script></body></html>`;

try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  await worker.evaluate(async ({ oldStart, epoch }) => {
    const key = 'margin:settings';
    const old = await chrome.storage.local.get(key);
    const legacyRow = { id: '90', sentAt: epoch, nickname: '旧档', amount: 5, message: '上一版保存的本场留言' };
    const legacy = {
      'margin:live-sc:901': { start: epoch + 20, items: [legacyRow], deleted: [] },
      'margin:live-sc:902': { start: oldStart, items: [legacyRow], deleted: [] },
    };
    for (let n = 0; n < 3; n++) {
      const start = oldStart - 10000 + n;
      legacy[`margin:live-sc:${800 + n}`] = {
        start, deleted: [], items: Array.from({length: 200}, (_, i) => ({
          ...legacyRow, id: String(i + 1), sentAt: start + i, message: 'x'.repeat(1950),
        })),
      };
    }
    await chrome.storage.local.set({
      ...legacy,
      [key]: { ...old[key], enabled: true, watch: true, theme: 'dark', intro: false, bg: { mode: 'off' } },
    });
  }, { oldStart, epoch });
  await installMocks(context);
  let firstStart = 0;
  let restartTime = 0;
  let checks = 0;
  let releaseLookup;
  const initialLookup = new Promise(resolve => { releaseLookup = resolve; });
  await context.route('https://api.live.bilibili.com/room/v1/Room/room_init?*', async route => {
    const requested = Number(new URL(route.request().url()).searchParams.get('id'));
    if (requested === 901) {
      checks++;
      await initialLookup;
    }
    return route.fulfill({
      headers: { 'access-control-allow-origin': 'https://live.bilibili.com' },
      json: { code: 0, data: {
        room_id: requested === 903 ? 902 : requested, short_id: requested === 903 ? 903 : 0,
        live_status: 1, live_time: requested === 901 && restartTime ? restartTime : oldStart,
      } },
    });
  });
  await context.route('https://live.bilibili.com/**', route => {
    const { pathname } = new URL(route.request().url());
    const room = Number(pathname.slice(1));
    if (![901, 902, 903].includes(room) && pathname !== '/p/fixture') return route.fallback();
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: html(room === 903 ? 902 : room || 901, room === 901 ? firstStart : oldStart, room === 903 ? 903 : 0),
    });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = () => page.getByRole('button', { name: 'SC 记录', exact: false });
  const panel = () => page.getByRole('region', { name: '本场 SC 回看' });
  const rows = () => panel().locator('.row');
  const count = n => expect(button()).toHaveText(`SC 记录（${n}）`, {timeout: 12000});
  const item = (id, message, fields = {}) => ({
    id, startTime: epoch, price: 2.5, time: 5, message, show: true, userInfo: { uname: '浮光' }, ...fields,
  });
  const receive = (...items) => page.evaluate(items => window.scFixture.receive(items), items);
  const ready = async () => {
    await expect(button()).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scFixture.counts())).toEqual([1, 1]);
  };
  await page.goto('https://live.bilibili.com/901');
  await ready();
  await count(0);
  const aside = page.locator('#aside-area-vm');
  const nativeList = page.locator('#chat-history-list');
  const note = page.locator('#pay-note-panel-vm');
  for (const width of [300, 420]) {
    await page.locator('html').evaluate((el, w) => el.style.setProperty('--aside-width', w + 'px'), width);
    for (const pinned of [false, true]) {
      await note.evaluate((el, active) => { el.textContent = active ? '醒目留言　谢谢主播' : ''; }, pinned);
      await nativeList.evaluate(el => el.scrollTop = 180);
      const scroll = await nativeList.evaluate(el => el.scrollTop);
      assert(scroll > 0);
      await aside.screenshot({path:join(out, `chat-${width}-${pinned}-closed.png`)});
      await expect(aside.locator('.footer')).toBeHidden();
      const [avatars, overlay, list] = await Promise.all(['.avatars','.chat-overlay-layer','#chat-history-list'].map(sel => aside.locator(sel).boundingBox()));
      assert(avatars.y + avatars.height <= overlay.y + 1);
      assert(overlay.y + overlay.height <= list.y + 1);
      await button().click();
      await aside.screenshot({path:join(out, `chat-${width}-${pinned}-open.png`)});
      await expect(panel().getByText('本场还没有收到 SC')).toBeVisible();
      await expect(panel().locator('.footer')).toBeVisible();
      await panel().getByRole('button', {name:'返回聊天',exact:false}).click();
      await expect(aside.locator('.footer')).toBeHidden();
      assert.equal(await nativeList.evaluate(el => el.scrollTop), scroll);
    }
  }
  await note.evaluate(el => { el.textContent = ''; });

  await button().click();
  await expect(panel().getByText('本场还没有收到 SC')).toBeVisible();
  await panel().getByRole('button', {name: '返回聊天', exact: false}).click();
  const input = page.getByRole('textbox', {name: '聊天输入'});
  await input.fill('保留光标的输入草稿');
  await input.press('End');
  const short = item(1, '五秒 SC 已自然到期，但这段完整留言可以继续读。');
  await receive(short);
  await expect(page.locator('#chat-msg-bubble-vm')).toHaveText(short.message);
  await count(0);
  firstStart = oldStart;
  await page.evaluate(start => window.scFixture.status('LIVE', start), oldStart);
  releaseLookup();
  await count(1);
  const budget = await worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter(key => key.startsWith('margin:live-sc:'));
    return { keys, bytes: await chrome.storage.local.getBytesInUse(keys) };
  });
  assert(!budget.keys.includes('margin:live-sc:800'), 'oldest imported room should be evicted');
  assert(budget.keys.includes('margin:live-sc:902'), 'a recently written legacy room should survive');
  assert(budget.bytes <= 1024 * 1024);
  await expect(page.locator('#chat-msg-bubble-vm')).toHaveText(short.message);
  await expect(page.locator('#chat-msg-bubble-vm')).toHaveText('', {timeout: 6500});
  await button().click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('保留光标的输入草稿');
  await expect(rows()).toHaveText([new RegExp(short.message)]);

  const repeated = item(2, '同内容也可以是两条真实留言。', { price: 30, time: 5, userInfo: {uname: '微雨'} });
  const long = item(4, '谢谢今晚的直播！这是一条长时留言。\n第二行不会被折叠。', {price: 100, time: 120, userInfo: {uname: '星野'}});
  await page.evaluate(items => window.scFixture.prefill(items), [item(8, '进房前的原生存量')]);
  await receive(short, repeated, {...repeated, id: 3}, long,
    item(5, '隐藏的留言', {show: false}), item(6, '时长未知的留言', {time: 0, price: 30}));
  await page.evaluate(() => window.scFixture.block(true));
  await receive(item(7, '用户屏蔽的留言'));
  await page.evaluate(() => window.scFixture.block(false));
  await count(5);
  await expect(rows().locator('.message')).toHaveText([
    '时长未知的留言', long.message.replace('\n', ' '), repeated.message, repeated.message, short.message,
  ]);
  await panel().getByRole('button', {name: '5 秒及以内'}).click();
  await expect(rows()).toHaveCount(3);
  await expect(panel().locator('.amount').first()).toHaveText('¥30');
  await panel().getByRole('button', {name: '全部'}).click();
  await expect(panel().locator('.row[data-id="4"] .message')).toHaveJSProperty('textContent', long.message);
  const [playerBox, panelBox, chatBox, controlsBox] = await Promise.all([
    page.locator('#player-ctnr').boundingBox(), panel().boundingBox(),
    page.locator('.chat-history-panel').boundingBox(), input.boundingBox(),
  ]);
  assert.deepEqual(panelBox, chatBox);
  assert(panelBox.x >= playerBox.x + playerBox.width && panelBox.y + panelBox.height <= controlsBox.y);
  await page.screenshot({ path: join(out, 'expanded-dark.png') });

  await page.evaluate(() => window.scFixture.moderated([1, 99]));
  await count(4);
  await receive(short, item(99, '删除通知先于重放'));
  await expect(rows().filter({hasText: short.message})).toHaveCount(0);
  await page.reload();
  await ready();
  await count(4);
  await receive(short, repeated, item(99, '删除通知先于重放'));
  await button().click();
  await expect(rows()).toHaveCount(4);

  const batch = Array.from({length: 200}, (_, offset) =>
    item(100 + offset, `容量测试 ${offset + 1}`, {time: undefined, startTime: epoch + 1}));
  await receive(...batch);
  await count(200);
  await expect(rows().first()).toHaveAttribute('data-id', '299');
  await expect(rows().last()).toHaveAttribute('data-id', '100');
  const body = panel().locator('.body');
  await body.evaluate(node => node.scrollTop = 760);
  const anchored = () => body.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const row = [...node.querySelectorAll('.row')].find(row => row.getBoundingClientRect().bottom > top);
    return [row.dataset.id, Math.round(row.getBoundingClientRect().top - top)];
  });
  const anchor = await anchored();
  await receive(item(300, '读取较旧记录时抵达的一条', {startTime: epoch + 2}));
  await expect(rows().first()).toHaveAttribute('data-id', '300');
  assert.deepEqual(await anchored(), anchor);
  await expect(rows().last()).toHaveAttribute('data-id', '101');
  await page.reload();
  await ready();
  await count(200);
  await button().click();
  await expect(rows().last()).toHaveAttribute('data-id', '101');

  await page.goto('https://live.bilibili.com/902');
  await ready();
  await count(1);
  await button().click();
  await expect(rows().locator('.message')).toHaveText(['上一版保存的本场留言']);
  await receive(item(300, '另一个房间可以收到同 ID'));
  await count(2);
  const secondTab = await context.newPage();
  await secondTab.goto('https://live.bilibili.com/902');
  const peerButton = secondTab.getByRole('button', { name: 'SC 记录', exact: false });
  await expect(peerButton).toHaveText('SC 记录（2）');
  await Promise.all([
    receive(item(301, '两标签共同收到的留言'), item(302, '仅第一标签收到')),
    secondTab.evaluate(items => window.scFixture.receive(items), [item(301, '两标签共同收到的留言'), item(303, '仅第二标签收到')]),
  ]);
  await count(5);
  await expect(peerButton).toHaveText('SC 记录（5）');
  await secondTab.close();
  await page.goto('https://live.bilibili.com/903');
  await ready();
  await count(5);
  await page.evaluate(({start, sample}) => {
    const send = update => window.dispatchEvent(new CustomEvent('margin:live-sc-update', { detail: JSON.stringify(update) }));
    send({type: 'room', room: '999', start, live: true});
    send({type: 'messages', room: '999', start, items: [sample]});
    send({type: 'delete', room: '901', start, ids: ['299']});
    send({type: 'room', room: '902', start: start + 60, live: true});
    send({type: 'messages', room: '902', start: start + 60, items: [sample]});
  }, { start: oldStart, sample: { id: '42', sentAt: epoch, amount: 10, nickname: '伪造', message: '错房错场' } });
  const archives = await worker.evaluate(() => chrome.storage.local.get(['margin:live-sc:999', 'margin:live-sc:901','margin:live-sc:902']));
  assert.equal(archives['margin:live-sc:999'], undefined);
  assert.equal(archives['margin:live-sc:901'].items.length, 200);
  assert.equal(archives['margin:live-sc:902'].start, oldStart);
  await page.goto('https://live.bilibili.com/901');
  await ready();
  await count(200);
  restartTime = Math.floor(Date.now() / 1000) + 1;
  const checksAtRestart = checks;
  await page.evaluate(start => {
    window.scFixture.status('PREPARING', start);
    window.scFixture.status('LIVE', start);
  }, oldStart);
  await count(0);
  await receive(item(1, '同一房间的新一场', {startTime: restartTime}));
  await count(1);
  assert.equal(checks - checksAtRestart, 1, 'one room-init check during an in-place restart');
  firstStart = restartTime;
  await page.reload();
  await ready();
  await count(1);
  await button().click();
  await expect(rows().locator('.message')).toHaveText(['同一房间的新一场']);
  await worker.evaluate(async () => {
    // The active archive cannot reclaim enough to recover from unrelated extension data.
    await chrome.storage.local.remove(['margin:live-sc:801', 'margin:live-sc:802']);
    const quota = chrome.storage.local.QUOTA_BYTES;
    const used = await chrome.storage.local.getBytesInUse(null);
    await chrome.storage.local.set({ 'test:fill-quota': 'x'.repeat(quota - used - 12000) });
  });
  await receive(item(400, '配额恢复后仍可保存', {startTime: restartTime}));
  await expect(panel().getByRole('status')).toHaveText('本机保存失败，本页仍可查看。');
  await expect(rows().locator('.message')).toHaveText(['配额恢复后仍可保存', '同一房间的新一场']);
  const [noticeBox, listBodyBox] = await Promise.all([
    panel().locator('.notice').boundingBox(),
    panel().locator('.body').boundingBox(),
  ]);
  assert(noticeBox && listBodyBox && noticeBox.height > 0 && noticeBox.y + noticeBox.height <= listBodyBox.y + 1,
    'storage error notice must render above the list without overlapping rows');
  await page.screenshot({ path: join(out, 'storage-retry.png') });
  await worker.evaluate(() => chrome.storage.local.remove('test:fill-quota'));
  await panel().getByRole('button', { name: '重试保存' }).click();
  await expect(panel().getByRole('status')).toBeHidden();
  await page.reload();
  await ready();
  await count(2);
  await button().click();
  await expect(rows().first().locator('.message')).toHaveText('配额恢复后仍可保存');
  await worker.evaluate(async () => {
    const key = 'margin:settings';
    const old = await chrome.storage.local.get(key);
    await chrome.storage.local.set({ [key]: { ...old[key], theme: 'light' } });
  });
  await expect(page.locator('html')).toHaveAttribute('data-margin-theme', 'light');
  await expect(panel()).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.screenshot({ path: join(out, 'expanded-light.png') });

  await page.goto('https://live.bilibili.com/901?margin=off');
  await expect(button()).toHaveCount(0);
  await page.goto('https://live.bilibili.com/p/fixture');
  await expect(button()).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log('SC replay: late metadata, expiry, filtering, deduplication, focus, withdrawal, legacy archives, safe scope, quota and retry, capacity, refresh and room/session navigation verified');
} finally {
  await context.close();
}
