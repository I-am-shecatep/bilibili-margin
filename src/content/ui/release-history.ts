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

export function releaseHistory(): HTMLDetailsElement {
  const content = h('div', { class: 'release-reader' });
  const details = h('details', { class: 'release-history' }, h('summary', {}, '历史更新公告'), content);
  let loading = false;
  const load = async () => {
    if (loading || content.querySelector('select')) return;
    loading = true;
    content.replaceChildren(h('p', { role: 'status' }, '正在读取公告…'));
    try {
      const response = await fetch(chrome.runtime.getURL('pages/release-history.json'));
      if (!response.ok) throw new Error('Archive unavailable');
      const entries: ReleaseEntry[] = await response.json();
      const select = h('select', { 'aria-label': '公告版本' });
      const article = h('article', { 'aria-label': '公告内容' });
      for (const [index, entry] of entries.entries()) {
        const date = entry.subtitle.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
        select.append(h('option', { value: index }, [entry.version, date, entry.legacy && '旧版分支'].filter(Boolean).join(' · ')));
      }
      const render = () => showEntry(article, entries[select.selectedIndex]);
      select.addEventListener('change', render);
      render();
      content.replaceChildren(h('label', {}, '公告版本 ', select), article);
    } catch {
      content.replaceChildren(h('p', { role: 'status' }, '未能读取本地公告。'),
        h('button', { type: 'button', class: 'ghost small', onclick: () => void load() }, '重试'));
    } finally { loading = false; }
  };
  details.addEventListener('toggle', () => { if (details.open) void load(); });
  return details;
}
