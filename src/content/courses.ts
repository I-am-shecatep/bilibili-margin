/**
 * MARGIN · Course page entry (mall.bilibili.com/lesson; standalone content script in the manifest, courses.js).
 * Redesigns the course list / player layout: injects styles, turns course titles into keyboard-operable buttons annotated with aria-current, shows chapter progress (current/total), and mounts the WatchSkin top bar.
 */
import { loadSettings, onSettingsChange, type Settings } from '../shared/settings';
import { applyAppearance } from './appearance';
import { h, icon, ICONS } from './dom';
import { injectFonts } from './fonts';
import { setUiEffects, setUserReducedMotion } from './motion';
import { isCoursePage, offByUrl } from './routes';
import { bindCoursePlayer, coursePlayerChanged } from './ui/course-player';
import type { WatchSkin } from './ui/watch';
import cards from './styles/media-cards.css?inline';
import watch from './watch.css?inline';
import css from './courses.css?inline';

// Match CSS-module names without their build-dependent hashes. Keep Bilibili's DOM and handlers in place.
const action = '[class*="_courseItem_"], [class*="_sectionWrapEnable_"], [class*="_chapterListWrap_"] [class*="_title_"]';
const current = '[class*="_sectionPlayName_"]';
const marked = '[data-margin-course-action]';
const root = document.getElementById('root');
const html = document.documentElement;
const dark = matchMedia('(prefers-color-scheme: dark)');
const style = document.createElement('style');
style.textContent = cards + '\n' + watch + '\n' + css;
const original = sessionStorage.getItem('margin:off') === '1';
if (original) sessionStorage.removeItem('margin:off');
let settings: Settings | undefined;
let frame = 0;
let skin: WatchSkin | undefined;
let loadingSkin = false;
let player: ReturnType<typeof bindCoursePlayer> | undefined;

function mountHeader(currentSettings: Settings): void {
  if (skin) {
    skin.setCourseVisible(true);
    skin.update(currentSettings);
    html.dataset.marginCourseHeader = '';
  } else if (!loadingSkin) {
    loadingSkin = true;
    void import(/* @vite-ignore */ chrome.runtime.getURL('pages/watch.js')).then(({ WatchSkin }) => {
      if (!style.isConnected || !settings) return;
      skin = new WatchSkin(settings, 'course');
      html.dataset.marginCourseHeader = '';
    }).catch(error => console.warn('[MARGIN] 课程顶栏加载失败', error)).finally(() => { loadingSkin = false; });
  }
}

function restoreAction(element: HTMLElement): void {
  delete element.dataset.marginCourseAction;
  element.removeAttribute('role');
  element.removeAttribute('tabindex');
  element.removeAttribute('aria-current');
}

function syncActions(): void {
  frame = 0;
  if (!root) return;
  player?.sync();
  for (const element of root.querySelectorAll<HTMLElement>(`${action}, ${marked}`)) {
    if (!element.matches(action)) { restoreAction(element); continue; }
    if (!element.matches(marked)) {
      if (element.matches('a, button, [tabindex], [role]')) continue;
      element.dataset.marginCourseAction = '';
      element.tabIndex = 0;
      element.setAttribute('role', 'button');
    }
    if (element.querySelector(current)) element.setAttribute('aria-current', 'true');
    else element.removeAttribute('aria-current');
  }
  for (const cover of root.querySelectorAll('[class*="_courseItem_"] .ant-image')) {
    if (!cover.querySelector('.margin-course-play')) cover.append(h('span', { class: 'margin-course-play', 'aria-hidden': 'true' }, icon(ICONS.play)));
  }
  const rows = [...root.querySelectorAll('#chapter-scroll [class*="_sectionWrap_"]')];
  const selected = rows.findIndex(row => row.querySelector(current)) + 1;
  const heading = root.querySelector<HTMLElement>('[class*="_chapterWrap_"] [class*="_titleWrap_"]');
  const hours = heading?.querySelector<HTMLElement>('[class*="_hours_"]');
  if (hours && heading) {
    const total = Number(hours.textContent?.match(/\d+/)?.[0]) || rows.length;
    if (selected && total >= selected) {
      heading.style.setProperty('--pod-p', String(selected / total));
      hours.dataset.marginCourseCount = `(${selected}/${total})`;
    } else {
      heading.style.removeProperty('--pod-p');
      delete hours.dataset.marginCourseCount;
    }
  }
}

const observer = new MutationObserver(records => {
  if (frame || !records.some(record => {
    const { target, type } = record;
    if (!(target instanceof Element)) return false;
    if (type === 'attributes') return target.matches(`${action}, ${marked}, [class*="_sectionName_"]`);
    return coursePlayerChanged(record);
  })) return;
  frame = requestAnimationFrame(syncActions);
});

function activateWithKeyboard(event: KeyboardEvent): void {
  if (event.defaultPrevented || (event.key !== 'Enter' && event.key !== ' ')) return;
  if (!(event.target instanceof HTMLElement) || !event.target.matches(marked)) return;
  event.preventDefault();
  if (!event.repeat) event.target.click();
}

function applySettings(): void {
  if (!root || !settings) return;
  const active = settings.enabled && settings.courseEnabled && isCoursePage() && !offByUrl() && !original;
  if (!active) {
    if (!style.isConnected) return;
    observer.disconnect();
    player?.dispose();
    player = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    root.removeEventListener('keydown', activateWithKeyboard);
    root.querySelectorAll<HTMLElement>(marked).forEach(restoreAction);
    root.querySelectorAll('.margin-course-play').forEach(element => element.remove());
    root.querySelector<HTMLElement>('[class*="_chapterWrap_"] [class*="_titleWrap_"]')?.style.removeProperty('--pod-p');
    root.querySelector<HTMLElement>('[data-margin-course-count]')?.removeAttribute('data-margin-course-count');
    skin?.setCourseVisible(false);
    style.remove();
    html.classList.remove('margin-skin', 'margin-course');
    delete html.dataset.marginCourse;
    delete html.dataset.marginCourseHeader;
    delete html.dataset.marginCourseStill;
    delete html.dataset.marginTheme;
    delete html.dataset.homeWidth;
    delete html.dataset.cols;
    html.style.removeProperty('--margin-rk');
    html.style.removeProperty('--margin-player-rk');
    html.style.removeProperty('--margin-sans');
    html.style.removeProperty('--margin-mono');
    html.style.removeProperty('--margin-title');
    applyAppearance(settings, false);
    return;
  }

  html.classList.add('margin-skin', 'margin-course');
  html.dataset.marginCourse = '';
  html.dataset.marginTheme = settings.theme === 'auto' ? (dark.matches ? 'dark' : 'light') : settings.theme;
  html.dataset.homeWidth = settings.homeWidth;
  html.dataset.cols = settings.cols ? String(settings.cols) : 'auto';
  html.toggleAttribute('data-margin-course-still', settings.reduceMotion || !settings.uiEffects);
  const sans = `${settings.bodyFont ? `"${settings.bodyFont}", ` : ''}"Geist", "Margin Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
  html.style.setProperty('--margin-rk', String(settings.radius / 100));
  html.style.setProperty('--margin-player-rk', settings.playerCorners ? '' : '0');
  html.style.setProperty('--margin-sans', settings.bodyFont ? sans : '');
  html.style.setProperty('--margin-mono', settings.monoNum ? '' : sans);
  html.style.setProperty('--margin-title', settings.titleFont === 'sans' ? sans : '');
  applyAppearance(settings);
  setUserReducedMotion(settings.reduceMotion);
  setUiEffects(settings.uiEffects);
  if (!style.isConnected) {
    injectFonts();
    document.head.append(style);
    player = bindCoursePlayer(root);
    syncActions();
    root.addEventListener('keydown', activateWithKeyboard);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }
  mountHeader(settings);
}

if (root && isCoursePage()) {
  const update = (next: Settings) => { settings = next; applySettings(); };
  onSettingsChange(update);
  void loadSettings().then(next => { if (!settings) update(next); }).catch(() => {});
  dark.addEventListener('change', applySettings);
  addEventListener('popstate', applySettings);
}
