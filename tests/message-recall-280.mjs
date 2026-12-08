import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-recall-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const a = '9223372036854775801', b = '9223372036854775802', c = '9223372036854775803';
const ts = Math.floor(Date.now() / 1000) - 5;
const record = (key, text, sender, time) => ({
  sender_uid: sender, msg_type: 1, msg_status: 0, msg_key: key, msg_seqno: key, timestamp: time,
  content: JSON.stringify({ content: text }),
});
const original = record(a, '悬停撤回', 1, ts);
const sent = record(b, '右键撤回', 1, ts + 1);
const remote = record(c, '跨设备撤回', 2, ts + 2);
const older = Array.from({ length: 22 }, (_, i) => record(String(100 + i), `此前的消息 ${i}`, 2, ts - 120 - i));
let records = [original], latest = original, receiptKey = b, refreshNumber = 0, recallGate;
const posts = [], errors = [];
const raw = async (route, body) => route.fulfill({
  contentType: 'application/json', headers: { 'access-control-allow-origin': 'https://message.bilibili.com', 'access-control-allow-credentials': 'true' },
  body: JSON.stringify(body).replace(/("(?:msg_key|msg_seqno)":)"(\d{19})"/g, '$1$2'),
});
try {
  await installMocks(ctx);
  let removed = false, attempts = 0;
  await ctx.addCookies([{ name: 'bili_jct', value: 'fixture-csrf', domain: '.bilibili.com', path: '/' }]);
  await ctx.route('**/remove_session', async route => {
    const body = new URLSearchParams(route.request().postData());
    assert.equal(route.request().method(), 'POST');
    assert.equal(body.get('talker_id'), '2');
    assert.equal(body.get('session_type'), '1');
    assert.equal(body.get('csrf'), 'fixture-csrf');
    removed = ++attempts > 1;
    await raw(route, { code: removed ? 0 : -400, message: '测试失败' });
  });
  await ctx.route('**/get_sessions?*', route => raw(route, { code: 0, data: { session_list: [
    { session_type: 1, talker_id: 2, account_info: { name: '测试会话' }, last_msg: latest },
    { session_type: 1, talker_id: 3, account_info: { name: '第二个会话' }, last_msg: record('9', `会话同步 ${refreshNumber}`, 3, ts - 60) },
  ].filter(session => !removed || session.talker_id !== 2) } }));
  await ctx.route('**/fetch_session_msgs?*', route => raw(route, { code: 0, data: {
    messages: [...records, record('8', `记录同步 ${refreshNumber}`, 2, ts - 60), ...older],
  } }));
  await ctx.route('**/web_im/v1/web_im/send_msg', async route => {
    const fields = new URLSearchParams(route.request().postData());
    posts.push([fields.get('msg[msg_type]'), fields.get('msg[content]')]);
    if (fields.get('msg[msg_type]') === '5' && recallGate) await recallGate;
    await raw(route, { code: 0, data: { msg_key: receiptKey } });
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  await sw.evaluate(() => chrome.storage.local.set({ 'margin:settings': { intro: false, weather: false, bg: { mode: 'off' } } }));
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('https://message.bilibili.com/#/whisper/mid2', { waitUntil: 'domcontentloaded' });
  const root = page.locator('#margin-root');
  const side = root.locator('.wh-s[data-talker="2"] .wh-sl');
  const log = root.locator('.wh-log'), draft = root.locator('.wh-input');
  const refresh = async trigger => {
    refreshNumber++;
    await trigger();
    await log.getByText(`记录同步 ${refreshNumber}`, { exact: true }).waitFor();
    await root.locator('.wh-s[data-talker="3"]').getByText(`会话同步 ${refreshNumber}`, { exact: true }).waitFor();
  };
  const first = log.locator(`.wh-m[data-key="${a}"]`);
  await first.hover();
  const hoverButton = first.getByRole('button', { name: '撤回消息' });
  await page.waitForFunction(key => {
    const el = document.querySelector('#margin-root').shadowRoot.querySelector(`.wh-m[data-key="${key}"] .wh-recall`);
    return el && getComputedStyle(el).opacity === '1';
  }, a);
  assert.equal(await hoverButton.evaluate(el => getComputedStyle(el).opacity), '1');
  await hoverButton.click();
  await side.filter({ hasText: /^你撤回了一条消息$/ }).waitFor();
  await log.locator(`.wh-tip[data-key="${a}"]`).waitFor();
  assert.deepEqual(posts, [['5', a]]);

  await draft.fill('右键撤回');
  await root.getByRole('button', { name: '发送', exact: true }).click();
  const fresh = log.locator(`.wh-m[data-key="${b}"]`);
  await fresh.getByText('右键撤回', { exact: true }).waitFor();
  await side.filter({ hasText: /^右键撤回$/ }).waitFor();
  await refresh(() => root.locator('.ms-refresh').evaluate(el => el.click()));
  await fresh.click({ button: 'right' });
  const action = root.getByRole('menuitem', { name: '撤回消息' });
  await action.waitFor();
  await page.keyboard.press('Escape');
  await action.waitFor({ state: 'detached' });
  assert(await fresh.locator('.wh-recall').evaluate(el => el.getRootNode().activeElement === el));
  await fresh.click({ button: 'right' });
  await action.click();
  await side.filter({ hasText: /^你撤回了一条消息$/ }).waitFor();
  await log.locator(`.wh-tip[data-key="${b}"]`).waitFor();
  assert.deepEqual(posts, [['5', a], ['1', JSON.stringify({ content: '右键撤回' })], ['5', b]]);

  // 延迟同步：服务端仍返回原正文，手动刷新不得恢复它或丢失新发的记录。
  await draft.fill('正在输入的草稿');
  const scrolled = await log.evaluate(el => { el.scrollTop = 80; return el.scrollTop; });
  assert.equal(scrolled, 80);
  await refresh(() => root.locator('.ms-refresh').evaluate(el => el.click()));
  assert.equal(await draft.textContent(), '正在输入的草稿');
  assert.equal(await log.evaluate(el => el.scrollTop), scrolled);
  assert(await draft.evaluate(el => el.getRootNode().activeElement === el));
  assert.equal(await side.textContent(), '你撤回了一条消息');
  assert.equal(await log.locator('.wh-tip').count(), 2);
  assert.equal(await log.locator('.wh-m.me').count(), 0);

  latest = { ...remote, msg_status: 1, msg_source: 8, timestamp: Math.max(ts + 10, Math.floor(Date.now() / 1000) + 1) };
  const event = { ...latest, msg_type: 5, msg_status: 0, msg_key: '9223372036854775804', content: c };
  records = [event, latest, { ...sent, msg_status: 1 }, { ...original, msg_status: 1 }];
  await draft.focus();
  await refresh(() => page.evaluate(() => window.dispatchEvent(new Event('focus'))));
  await side.filter({ hasText: /^撤回了一条消息$/ }).waitFor();
  await log.locator(`.wh-tip[data-key="${c}"]`).waitFor();
  assert.equal(await log.getByText('撤回了一条消息', { exact: true }).count(), 1);
  assert.equal(await log.locator('.wh-tip').count(), 3);
  assert.equal(await draft.textContent(), '正在输入的草稿');
  assert(await draft.evaluate(el => el.getRootNode().activeElement === el));

  // 本机刚发送，另一台设备撤回同一个 key，服务端状态要能取代本机预览。
  receiptKey = '9223372036854775805';
  await draft.fill('在另一台设备撤回我发送的消息');
  await root.getByRole('button', { name: '发送', exact: true }).click();
  await side.filter({ hasText: /^在另一台设备撤回我发送的消息$/ }).waitFor();
  latest = { ...record(receiptKey, '在另一台设备撤回我发送的消息', 1, ts + 11), msg_status: 1, msg_source: 8 };
  records.unshift(latest);
  await refresh(() => page.evaluate(() => window.dispatchEvent(new Event('focus'))));
  await side.filter({ hasText: /^你撤回了一条消息$/ }).waitFor();
  await log.locator(`.wh-tip[data-key="${receiptKey}"]`).waitFor();
  assert.equal(await log.locator('.wh-m.me').count(), 0);

  // 撤回请求尚未收到回执时，同一会话出现另一条新消息。
  const olderKey = '9223372036854775806';
  latest = record(olderKey, '撤回请求进行中', 1, Math.floor(Date.now() / 1000) + 15);
  records.unshift(latest);
  await refresh(() => page.evaluate(() => window.dispatchEvent(new Event('focus'))));
  let release;
  recallGate = new Promise(resolve => { release = resolve; });
  const recallRequest = page.waitForRequest(r => r.url().endsWith('/send_msg') && new URLSearchParams(r.postData()).get('msg[content]') === olderKey);
  await log.locator(`[data-key="${olderKey}"] .wh-recall`).click();
  await recallRequest;
  latest = record('9223372036854775807', '并发收到的新消息', 2, latest.timestamp + 1);
  records.unshift(latest);
  try {
    await refresh(() => page.evaluate(() => window.dispatchEvent(new Event('focus'))));
    await side.filter({ hasText: /^并发收到的新消息$/ }).waitFor();
  } finally { release(); }
  await log.locator(`.wh-tip[data-key="${olderKey}"]`).waitFor();
  assert.equal(await log.getByText('并发收到的新消息', { exact: true }).count(), 1);
  assert.equal(await side.textContent(), '并发收到的新消息');
  const remove = root.getByRole('button', { name: '删除会话' });
  page.once('dialog', dialog => dialog.dismiss());
  await remove.click();
  assert.equal(attempts, 0);
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await root.getByText('删除会话失败：测试失败').waitFor();
  await side.waitFor();
  await root.locator('.wh-s[data-talker="3"]').click();
  const removeFromList = async accept => {
    await root.locator('.wh-s[data-talker="2"]').click({button:'right'});
    page.once('dialog', dialog => {
      assert.match(dialog.message(), /测试会话/);
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await root.getByRole('menuitem',{name:'删除会话'}).click();
  };
  await removeFromList(false);
  assert.equal(attempts,1);
  await removeFromList(true);
  await side.waitFor({ state: 'detached' });
  await root.locator('.wh-s[data-talker="3"]').waitFor();
  assert.equal(attempts, 2);
  assert.equal(new URL(page.url()).hash, '#/whisper/mid3');
  await page.reload(); await root.locator('.wh-s[data-selected][data-talker="3"]').waitFor();
  assert.equal(await side.count(),0);
  assert.deepEqual(errors, []);
  console.log('PASS #280 exact recall keys, both actions, delayed history, cross-device notices and previews');
} finally {
  await ctx.close();
}
