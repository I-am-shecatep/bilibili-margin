// Live room module: mounts a "this-stream SC review" panel above the chat area, keeps the latest 200 entries per stream locally, and supports filtering by "5s and under" (dist/pages/live-sc.js)
// Persistence writes go through chrome.runtime; if local saving fails, this page remains viewable and can retry.
import { SC_CHAT_ASIDE, SC_CHAT_CONTROL, SC_START, type LiveSc } from '../live-sc-protocol';
import { isLive } from '../routes';
import { applyChanges, archiveAt, emptyArchive, keyForRoom, type Archive, type Change, type ScArchiveWrite, type Scope } from '../../shared/live-sc-archive';
import { receiveLiveSc, retainChanges } from './live-sc-receiver';
import css from './live-sc.css?inline';

const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const amount = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 0 });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

type OpenArchive = {
  scope: Scope;
  saved: Archive;
  pending: Change[];
  writing: Change[];
  revision: number;
  failures: number;
  retry?: ReturnType<typeof setTimeout>;
  failed: boolean;
};

export function mountLiveSc(): void {
  const host = document.createElement('div');
  host.id = 'margin-live-sc';
  const root = host.attachShadow({ mode: 'open' });
  const style = el('style', '', css);
  const bar = el('div', 'bar');
  const toggle = el('button', 'toggle', 'SC 记录（0）');
  const section = el('section', 'panel');
  const back = el('button', 'back', '‹ 返回聊天');
  const filters = el('div', 'filters');
  const all = el('button', 'filter', '全部');
  const brief = el('button', 'filter', '5 秒及以内');
  const body = el('div', 'body');
  const list = el('ol', 'list');
  const emptyState = el('p', 'empty');
  const notice = el('div', 'notice');
  const warning = el('span', '', '本机保存失败，本页仍可查看。');
  const retry = el('button', 'retry', '重试保存');
  warning.setAttribute('role', 'status');
  notice.hidden = true;
  notice.append(warning, retry);
  const footer = el('p', 'footer', '最新在前 · 本场本机保留最近 200 条');
  section.id = 'margin-sc-panel';
  section.setAttribute('aria-label', '本场 SC 回看');
  toggle.setAttribute('aria-controls', section.id);
  body.setAttribute('aria-label', 'SC 记录列表');
  body.tabIndex = 0;
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '按展示时长筛选');
  for (const button of [toggle, back, all, brief, retry]) button.type = 'button';
  filters.append(all, brief);
  body.append(list, emptyState);
  section.append(back, filters, notice, body, footer);
  bar.append(toggle);
  root.append(style, bar);

  let current: OpenArchive | undefined;
  let items: LiveSc[] = [];
  let shortOnly = false;
  let opened = false;
  const dateLabel = (sentAt: Date) => sentAt.toDateString() === new Date().toDateString()
    ? time.format(sentAt) : `${date.format(sentAt)} ${time.format(sentAt)}`;
  const render = (preserveScroll = true) => {
    toggle.textContent = `SC 记录（${items.length}）`;
    if (!opened) return;
    const bounds = body.getBoundingClientRect();
    const anchor = preserveScroll && body.scrollTop > 0
      ? [...list.children].find(row => row.getBoundingClientRect().bottom > bounds.top) as HTMLElement | undefined
      : undefined;
    const anchorId = anchor?.dataset.id;
    const offset = anchor?.getBoundingClientRect().top ?? 0;
    const rows = items.filter(item => !shortOnly || (item.duration !== undefined && item.duration <= 5));
    const fragment = document.createDocumentFragment();
    let replacement: HTMLElement | undefined;
    for (const item of rows) {
      const row = el('li', 'row');
      row.dataset.id = item.id;
      const sentAt = new Date(item.sentAt * 1000);
      const heading = el('div', 'meta');
      const nickname = el('span', 'nickname', item.nickname);
      nickname.title = item.nickname;
      const price = el('span', 'amount', amount.format(item.amount));
      const stamp = el('time', 'time', dateLabel(sentAt));
      stamp.dateTime = sentAt.toISOString();
      heading.append(nickname, price, stamp);
      row.append(heading, el('p', 'message', item.message));
      fragment.append(row);
      if (item.id === anchorId) replacement = row;
    }
    list.replaceChildren(fragment);
    if (replacement) body.scrollTop += replacement.getBoundingClientRect().top - offset;
    else if (!preserveScroll) body.scrollTop = 0;
    emptyState.hidden = rows.length > 0;
    emptyState.textContent = shortOnly ? '本场还没有收到 5 秒及以内的 SC' : '本场还没有收到 SC';
    all.setAttribute('aria-pressed', String(!shortOnly));
    brief.setAttribute('aria-pressed', String(shortOnly));
  };
  const setOpen = (value: boolean) => {
    opened = value;
    host.toggleAttribute('data-open', value);
    if (value) root.append(section);
    else section.remove();
    toggle.setAttribute('aria-expanded', String(value));
    if (value) render(false);
  };
  toggle.addEventListener('click', () => {
    setOpen(!opened);
    if (root.activeElement === toggle && opened) back.focus({ preventScroll: true });
  });
  back.addEventListener('click', () => {
    const restoreFocus = root.activeElement === back;
    setOpen(false);
    if (restoreFocus) toggle.focus({ preventScroll: true });
  });
  root.addEventListener('keydown', event => {
    if ((event as KeyboardEvent).key === 'Escape' && opened) {
      event.stopPropagation();
      setOpen(false);
      toggle.focus({ preventScroll: true });
    }
  });
  for (const button of [toggle, back, all, brief, retry]) {
    // Clicking from the native input leaves the draft and its caret in place.
    button.addEventListener('mousedown', event => event.preventDefault());
  }
  all.addEventListener('click', () => { shortOnly = false; render(false); });
  brief.addEventListener('click', () => { shortOnly = true; render(false); });
  setOpen(false);

  const refresh = (archive: OpenArchive, preserveScroll = true) => {
    notice.hidden = !archive.failed;
    items = archive.failed ? applyChanges(archive.saved, [...archive.writing, ...archive.pending]).items : archive.saved.items;
    render(preserveScroll);
  };
  const read = async (archive: OpenArchive) => {
    const key = keyForRoom(archive.scope.room);
    const revision = archive.revision;
    try {
      const stored = (await chrome.storage.local.get(key))[key];
      if (current !== archive || archive.revision !== revision) return;
      archive.saved = archiveAt(stored, archive.scope.start);
      if (!archive.pending.length && !archive.writing.length) archive.failed = false;
      refresh(archive);
    } catch {
      if (current === archive) { archive.failed = true; refresh(archive); }
    }
  };
  const flush = async (archive: OpenArchive) => {
    if (current !== archive || location.pathname !== archive.scope.path || archive.writing.length || !archive.pending.length) return;
    clearTimeout(archive.retry);
    archive.retry = undefined;
    const batch = archive.writing = archive.pending;
    archive.pending = [];
    const revision = archive.revision;
    try {
      const reply = await chrome.runtime.sendMessage<ScArchiveWrite, { ok: boolean; saved?: Archive }>({
        margin: 'live-sc-archive', scope: archive.scope, changes: batch,
      });
      if (!reply?.ok) throw new Error('SC archive request failed');
      archive.writing = [];
      if (current !== archive) return;
      if (reply.saved && revision === archive.revision) archive.saved = reply.saved;
      archive.failed = false;
      archive.failures = 0;
      refresh(archive);
      void flush(archive);
    } catch (error) {
      archive.writing = [];
      if (current !== archive) return;
      if (!archive.failures) console.warn('[MARGIN] SC local archive write failed', String(error));
      archive.pending = retainChanges([...batch, ...archive.pending]);
      archive.failed = true;
      const delay = [750, 3000][archive.failures++];
      if (delay) archive.retry = setTimeout(() => { archive.retry = undefined; void flush(archive); }, delay);
      refresh(archive);
    }
  };
  const switchScope = (scope?: Scope) => {
    clearTimeout(current?.retry);
    current = scope && {
      scope, saved: emptyArchive(scope.start), pending: [], writing: [], revision: 0, failures: 0, failed: false,
    };
    notice.hidden = true;
    items = [];
    shortOnly = false;
    render(false);
    if (current) void read(current);
  };
  retry.addEventListener('click', () => {
    if (!current) return;
    current.failures = 0;
    if (current.pending.length) void flush(current);
    else void read(current);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !current) return;
    const change = changes[keyForRoom(current.scope.room)];
    if (!change) return;
    current.revision++;
    current.saved = archiveAt(change.newValue, current.scope.start);
    if (!current.writing.length) refresh(current);
  });

  const size = new ResizeObserver(([entry]) => {
    if (entry) host.style.setProperty('--margin-sc-height', `${entry.contentRect.height}px`);
  });
  let mountedHistory: Element | undefined;
  const mount = () => {
    const aside = document.querySelector(SC_CHAT_ASIDE);
    const control = aside?.querySelector(`:scope > ${SC_CHAT_CONTROL}`);
    const history = aside?.querySelector(':scope > .chat-history-panel');
    if (!aside || !control || !history) return false;
    if (mountedHistory !== history) {
      size.disconnect();
      size.observe(history);
      mountedHistory = history;
    }
    if (control.previousElementSibling !== host) control.before(host);
    observer.disconnect();
    observer.observe(aside, { childList: true });
    if (aside.parentElement) observer.observe(aside.parentElement, { childList: true });
    return true;
  };
  const observer = new MutationObserver(() => {
    if (mount()) return;
    observer.disconnect();
    retryMount(Date.now() + 15000);
  });
  function retryMount(deadline: number): void {
    if (!mount() && isLive() && Date.now() < deadline) setTimeout(() => retryMount(deadline), 250);
  }
  retryMount(Date.now() + 45000);
  receiveLiveSc(switchScope, change => {
    if (!current) return;
    current.pending = retainChanges([...current.pending, change]);
    if (current.failed) refresh(current);
    if (!current.retry && current.failures < 3) void flush(current);
  });
  window.dispatchEvent(new Event(SC_START));
}
