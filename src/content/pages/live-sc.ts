import { SC_CHAT_ASIDE, SC_CHAT_CONTROL, SC_START, SC_UPDATE, scId, scMessage, type LiveSc, type ScUpdate } from '../live-sc-protocol';
import { isLive } from '../routes';
import css from './live-sc.css?inline';

const LIMIT = 200;
const keyForRoom = (room: string) => `margin:live-sc:${room}`;
const compare = (a: Pick<LiveSc, 'sentAt' | 'id'>, b: Pick<LiveSc, 'sentAt' | 'id'>) =>
  b.sentAt - a.sentAt || b.id.length - a.id.length || b.id.localeCompare(a.id);
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const amount = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', minimumFractionDigits: 0 });

type Archive = {
  start: number;
  items: LiveSc[];
  deleted: string[];
  cutoff?: Pick<LiveSc, 'sentAt' | 'id'>;
};
type Scope = { room: string; start: number; path: string };
const empty = (start: number): Archive => ({ start, items: [], deleted: [] });

function archiveAt(value: Archive | undefined, start: number): Archive {
  if (value?.start !== start || !Array.isArray(value.items) || !Array.isArray(value.deleted)) return empty(start);
  return value;
}

async function save(scope: Scope, update: Exclude<ScUpdate, { type: 'room' }>): Promise<void> {
  const key = keyForRoom(scope.room);
  const write = async () => {
    const stored = (await chrome.storage.local.get(key))[key] as Archive | undefined;
    // A tab still open on the previous broadcast must not replace a newer one.
    if (stored && stored.start > scope.start) return;
    const archive = archiveAt(stored, scope.start);
    const ids = new Set(archive.deleted);
    const rows = new Map(archive.items.map(item => [item.id, item]));
    let changed = false;
    if (update.type === 'messages') {
      for (const item of update.items) {
        if (item.sentAt < scope.start || ids.has(item.id) || rows.has(item.id)
          || (archive.cutoff && compare(item, archive.cutoff) >= 0)) continue;
        rows.set(item.id, item);
        changed = true;
      }
    } else {
      for (const id of update.ids) {
        if (ids.has(id)) continue;
        ids.add(id);
        rows.delete(id);
        changed = true;
      }
    }
    if (!changed) return;
    const ordered = [...rows.values()].sort(compare);
    const evicted = ordered[LIMIT];
    const next: Archive = {
      start: scope.start,
      items: ordered.slice(0, LIMIT),
      deleted: [...ids].slice(-1000),
      cutoff: evicted ? { id: evicted.id, sentAt: evicted.sentAt } : archive.cutoff,
    };
    await chrome.storage.local.set({ [key]: next });
  };
  // Multiple tabs on this origin can receive the same batch in parallel.
  return navigator.locks.request(key, write);
}

function parse(event: Event): ScUpdate | undefined {
  const detail = (event as CustomEvent<unknown>).detail;
  if (typeof detail !== 'string' || detail.length > 6_000_000) return;
  try {
    const value = JSON.parse(detail);
    if (!scId(value?.room) || !Number.isSafeInteger(value.start) || value.start < 0 || value.start > 8.64e12) return;
    const { type, start } = value;
    const room = String(value.room);
    if (type === 'room') return { type, room, start };
    if (!start) return;
    if (type === 'messages' && Array.isArray(value.items)) {
      const items = value.items.slice(0, 500).map(scMessage).filter((item: LiveSc | undefined): item is LiveSc => !!item);
      return { type, room, start, items };
    }
    if (type === 'delete' && Array.isArray(value.ids)) {
      return { type, room, start, ids: value.ids.slice(0, 1000).map(scId).filter(Boolean) };
    }
  } catch { /* Ignore messages unrelated to the bridge. */ }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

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
  const footer = el('p', 'footer', '最新在前 · 本场本机保留最近 200 条');
  section.id = 'margin-sc-panel';
  section.setAttribute('aria-label', '本场 SC 回看');
  toggle.setAttribute('aria-controls', section.id);
  body.setAttribute('aria-label', 'SC 记录列表');
  body.tabIndex = 0;
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '按展示时长筛选');
  for (const button of [toggle, back, all, brief]) button.type = 'button';
  filters.append(all, brief);
  body.append(list, emptyState);
  section.append(back, filters, body, footer);
  bar.append(toggle);
  root.append(style, bar, section);

  let scope: Scope | undefined;
  let items: LiveSc[] = [];
  let shortOnly = false;
  let opened = false;
  let changedDuringRead = false;
  let storageFailed = false;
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
    emptyState.textContent = storageFailed ? '本机记录暂不可用' : shortOnly ? '本场还没有收到 5 秒及以内的 SC' : '本场还没有收到 SC';
    all.setAttribute('aria-pressed', String(!shortOnly));
    brief.setAttribute('aria-pressed', String(shortOnly));
  };
  const setOpen = (value: boolean) => {
    opened = value;
    section.hidden = !value;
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
  for (const button of [toggle, back, all, brief]) {
    // Clicking from the native input leaves the draft and its caret in place.
    button.addEventListener('mousedown', event => event.preventDefault());
  }
  all.addEventListener('click', () => { shortOnly = false; render(false); });
  brief.addEventListener('click', () => { shortOnly = true; render(false); });
  setOpen(false);

  const read = async (current: Scope) => {
    const key = keyForRoom(current.room);
    try {
      const stored = (await chrome.storage.local.get(key))[key] as Archive | undefined;
      if (scope !== current || changedDuringRead) return;
      items = archiveAt(stored, current.start).items;
      render();
    } catch {
      if (scope === current) { storageFailed = true; render(); }
    }
  };
  const switchScope = (next?: Scope) => {
    if (scope && next && scope.room === next.room && scope.start === next.start && scope.path === next.path) return;
    scope = next;
    changedDuringRead = false;
    storageFailed = false;
    items = [];
    shortOnly = false;
    render(false);
    if (next?.start) void read(next);
  };
  let writes = Promise.resolve();
  window.addEventListener(SC_UPDATE, event => {
    const update = parse(event);
    if (!update || !isLive()) return;
    if (update.type === 'room') {
      switchScope({ room: update.room, start: update.start, path: location.pathname });
      return;
    }
    const current = scope;
    if (current?.room !== update.room || current.start !== update.start || current.path !== location.pathname) return;
    if (update.type === 'messages' ? !update.items.length : !update.ids.length) return;
    writes = writes.then(() => save(current, update)).catch(() => {
      if (scope === current) { storageFailed = true; render(); }
    });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !scope?.start) return;
    const change = changes[keyForRoom(scope.room)];
    if (!change) return;
    changedDuringRead = true;
    storageFailed = false;
    items = archiveAt(change.newValue as Archive | undefined, scope.start).items;
    render();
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
  function routeChanged(): void {
    if (!isLive() || (scope && scope.path !== location.pathname)) switchScope();
  }
  const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('navigatesuccess', routeChanged);
  window.addEventListener('popstate', routeChanged);
  window.dispatchEvent(new Event(SC_START));
}
