/** Local search history: never calls Bilibili directly — reads/writes go through chrome.runtime messages to the extension background (shared/privacy), which also migrates legacy localStorage records; controlled by the "search history" setting switch, and cleared when that switch is off */
import { loadSettings, onSettingsChange } from '../../shared/settings';
import { cleanHistory, SEARCH_HISTORY_KEY, type HistoryMessage, type SearchEntry } from '../../shared/privacy';

const LEGACY_HISTORY_KEY = 'margin:search-history';
let entries: SearchEntry[] = [];
let started = false;
let revision = 0;
let enabled = false;
const notify = () => dispatchEvent(new Event('margin:search-history'));

function ask(message: HistoryMessage, legacyRaw?: string): void {
  const current = ++revision;
  chrome.runtime.sendMessage(message).then(response => {
    if (response?.ok && response.legacyHandled && legacyRaw !== undefined) {
      try {
        if (localStorage.getItem(LEGACY_HISTORY_KEY) === legacyRaw) localStorage.removeItem(LEGACY_HISTORY_KEY);
      } catch { /* 网页存储可能不可用，已迁移的扩展记录仍可使用 */ }
    }
    if (current !== revision || !response?.ok) return;
    entries = cleanHistory(response.entries);
    notify();
  }).catch(() => { if (current === revision) { entries = []; notify(); } });
}

function readHistory(): void {
  if (enabled) {
    try {
      const raw = localStorage.getItem(LEGACY_HISTORY_KEY);
      if (raw && raw.length <= 16_384) {
        const legacy: unknown = JSON.parse(raw);
        if (Array.isArray(legacy)) {
          ask({ margin: 'privacy', op: 'history-read', legacy: legacy.slice(0, 8) }, raw);
          return;
        }
      }
    } catch { /* 旧记录不可读时继续读取扩展内记录 */ }
  }
  ask({ margin: 'privacy', op: 'history-read' });
}

function start(): void {
  if (started) return;
  started = true;
  let initialized = false;
  loadSettings().then(data => {
    if (initialized) return;
    initialized = true;
    enabled = data.searchHistory;
    if (enabled) readHistory();
    notify();
  }).catch(() => {});
  onSettingsChange((next) => {
    if (initialized && enabled === next.searchHistory) return;
    initialized = true;
    enabled = next.searchHistory;
    if (enabled) readHistory();
    else { ++revision; entries = []; }
    notify();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SEARCH_HISTORY_KEY]) return;
    entries = enabled ? cleanHistory(changes[SEARCH_HISTORY_KEY].newValue) : [];
    notify();
  });
}

export function isSearchHistoryEnabled(): boolean { start(); return enabled; }
export function searchHistory(): string[] { return isSearchHistoryEnabled() ? cleanHistory(entries).map(entry => entry.text) : []; }
export function rememberSearch(query: string): void {
  start();
  if (enabled && query.trim() && query.length <= 200) entries = cleanHistory([{ text: query.trim(), at: Date.now() }, ...entries.filter(entry => entry.text !== query.trim())]);
  ask({ margin: 'privacy', op: 'history-remember', query });
}
export function forgetSearch(query?: string): void {
  start();
  entries = query === undefined ? [] : entries.filter(entry => entry.text !== query);
  ask({ margin: 'privacy', op: 'history-forget', query });
  notify();
}
