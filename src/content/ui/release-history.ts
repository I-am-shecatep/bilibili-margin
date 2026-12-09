/**
 * Historical release notes: when expanded, reads local pages/release-history.json and renders each version's notes, switched via a searchable version selector (combobox).
 */
import { h } from '../dom';

interface ReleaseEntry {
  version: string;
  subtitle: string;
  legacy: boolean;
  body: string;
}

function plainText(line: string): string {
  return line.replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
}

function showEntry(article: HTMLElement, entry: ReleaseEntry): void {
  article.replaceChildren();
  if (entry.subtitle) article.append(h('p', { class: 'release-meta' }, entry.subtitle));
  let list: HTMLUListElement | undefined;
  for (const line of entry.body.split('\n')) {
    const text = line.trim();
    if (!text) continue;
    if (text.startsWith('- ')) {
      if (!list) {
        list = h('ul', { class: 'update-notes' });
        article.append(list);
      }
      list.append(h('li', {}, plainText(text.slice(2))));
    } else {
      list = undefined;
      const heading = /^#{3,4} (.+)$/.exec(text);
      article.append(heading ? h('h4', {}, heading[1]) : h('p', {}, plainText(text)));
    }
  }
}

// Searchable combobox interaction adapted for the extension's shadow roots and toolbar popup.
function versionPicker(entries: ReleaseEntry[], onSelect: (entry: ReleaseEntry) => void): HTMLElement {
  const id = 'release-list-' + crypto.randomUUID();
  const items = entries.map((entry, index) => {
    const date = entry.subtitle.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const meta = [date, entry.legacy && '旧版分支'].filter(Boolean).join(' · ');
    return { index, version: entry.version, meta, label: [entry.version, meta].filter(Boolean).join(' · ') };
  });
  const input = h('input', { type: 'text', role: 'combobox', autocomplete: 'off', spellcheck: 'false',
    'aria-label': '公告版本', 'aria-autocomplete': 'list', 'aria-controls': id, 'aria-expanded': 'false',
    placeholder: '搜索版本号或日期' });
  const list = h('div', { id, role: 'listbox', 'aria-label': '公告版本', class: 'release-options' });
  const empty = h('p', { role: 'status', class: 'release-empty' });
  const panel = h('div', { class: 'release-results', hidden: true }, list, empty);
  const field = h('label', { class: 'release-field' }, h('span', {}, '公告版本'), input);
  const root = h('div', { class: 'release-picker' }, field, panel);
  let selected = 0, active = 0, matches = items;
  input.value = items[selected].label;

  function highlight(position: number) {
    list.children[active]?.removeAttribute('data-active');
    active = position;
    const row = list.children[active] as HTMLElement | undefined;
    if (!row) { input.removeAttribute('aria-activedescendant'); return; }
    row.setAttribute('data-active', '');
    input.setAttribute('aria-activedescendant', row.id);
    const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (delta < 0) list.scrollTop += delta;
    else if (delta + row.offsetHeight > list.clientHeight) list.scrollTop += delta + row.offsetHeight - list.clientHeight;
  }
  function filter(query: string) {
    const term = query.trim().toLowerCase();
    matches = items.filter(item => item.label.toLowerCase().includes(term));
    list.replaceChildren(...matches.map((item, pos) => h('div', { role: 'option', id: id + '-' + item.index,
      'data-pos': pos, 'aria-selected': String(item.index === selected) },
      h('strong', {}, item.version), h('small', {}, item.meta))));
    empty.textContent = matches.length ? '' : '没有匹配的版本';
    highlight(Math.max(0, matches.findIndex(item => item.index === selected)));
  }
  function open() {
    if (!panel.hidden) return;
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    input.value = '';
    filter('');
  }
  function close() {
    panel.hidden = true;
    input.value = items[selected].label;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function choose(position: number) {
    const item = matches[position];
    if (!item) return;
    selected = item.index;
    close();
    onSelect(entries[selected]);
  }

  input.addEventListener('focus', open);
  input.addEventListener('click', open);
  input.addEventListener('beforeinput', open);
  input.addEventListener('input', () => filter(input.value));
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (panel.hidden) open();
      else if (matches.length) highlight(Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (panel.hidden) open(); else choose(active);
    } else if (event.key === 'Escape' && !panel.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  list.addEventListener('mousedown', event => {
    if ((event.target as Element).closest('[role="option"]')) event.preventDefault();
  });
  list.addEventListener('click', event => {
    const option = (event.target as Element).closest<HTMLElement>('[role="option"]');
    if (option) choose(Number(option.dataset.pos));
  });
  return root;
}

export function releaseHistory(): HTMLDetailsElement {
  const content = h('div', { class: 'release-reader' });
  const details = h('details', { class: 'release-history' }, h('summary', {}, '历史更新公告'), content);
  let loading = false;
  const load = async () => {
    if (loading || content.querySelector('.release-picker')) return;
    loading = true;
    content.replaceChildren(h('p', { role: 'status' }, '正在读取公告…'));
    try {
      const response = await fetch(chrome.runtime.getURL('pages/release-history.json'));
      if (!response.ok) throw new Error('Archive unavailable');
      const entries: ReleaseEntry[] = await response.json();
      const article = h('article', { 'aria-label': '公告内容' });
      showEntry(article, entries[0]);
      content.replaceChildren(versionPicker(entries, entry => showEntry(article, entry)), article);
    } catch {
      content.replaceChildren(h('p', { role: 'status' }, '未能读取本地公告。'),
        h('button', { type: 'button', class: 'ghost small', onclick: () => void load() }, '重试'));
    } finally { loading = false; }
  };
  details.addEventListener('toggle', () => { if (details.open) void load(); });
  return details;
}
