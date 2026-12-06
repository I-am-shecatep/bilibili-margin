import { loadSettings, onSettingsChange, type Settings } from '../shared/settings';
import { applyAppearance } from './appearance';
import { injectFonts } from './fonts';
import { isCoursePage, offByUrl } from './routes';
import css from './courses.css?inline';

// Match CSS-module names without their build-dependent hashes. Keep Bilibili's DOM and handlers in place.
const action = '[class*="_courseItem_"], [class*="_sectionWrapEnable_"], [class*="_chapterListWrap_"] [class*="_title_"]';
const current = '[class*="_sectionPlayName_"]';
const marked = '[data-margin-course-action]';
const root = document.getElementById('root');
const html = document.documentElement;
const dark = matchMedia('(prefers-color-scheme: dark)');
const style = document.createElement('style');
style.textContent = css;
let settings: Settings | undefined;
let frame = 0;

function restoreAction(element: HTMLElement): void {
  delete element.dataset.marginCourseAction;
  element.removeAttribute('role');
  element.removeAttribute('tabindex');
  element.removeAttribute('aria-current');
}

function syncActions(): void {
  frame = 0;
  if (!root) return;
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
}

const observer = new MutationObserver(records => {
  if (frame || !records.some(({ target, type }) => {
    if (!(target instanceof Element)) return false;
    if (type === 'attributes') return target.matches(`${action}, ${marked}, [class*="_sectionName_"]`);
    return !target.closest('[class*="_videoWrap_"]');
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
  const active = settings.enabled && settings.courseEnabled && isCoursePage() && !offByUrl();
  if (!active) {
    if (!style.isConnected) return;
    observer.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    root.removeEventListener('keydown', activateWithKeyboard);
    root.querySelectorAll<HTMLElement>(marked).forEach(restoreAction);
    style.remove();
    delete html.dataset.marginCourse;
    delete html.dataset.marginCourseStill;
    html.style.removeProperty('--margin-rk');
    html.style.removeProperty('--margin-course-player-radius');
    html.style.removeProperty('--margin-course-font');
    applyAppearance(settings, false);
    return;
  }

  html.dataset.marginCourse = settings.theme === 'auto' ? (dark.matches ? 'dark' : 'light') : settings.theme;
  html.toggleAttribute('data-margin-course-still', settings.reduceMotion || !settings.uiEffects);
  html.style.setProperty('--margin-rk', String(settings.radius / 100));
  html.style.setProperty('--margin-course-player-radius', settings.playerCorners ? 'calc(16px * var(--margin-rk))' : '0px');
  html.style.setProperty('--margin-course-font', settings.bodyFont ? `"${settings.bodyFont}", var(--course-sans)` : 'var(--course-sans)');
  applyAppearance(settings);
  if (!style.isConnected) {
    injectFonts();
    document.head.append(style);
    syncActions();
    root.addEventListener('keydown', activateWithKeyboard);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }
}

if (root && isCoursePage()) {
  const update = (next: Settings) => { settings = next; applySettings(); };
  onSettingsChange(update);
  void loadSettings().then(next => { if (!settings) update(next); }).catch(() => {});
  dark.addEventListener('change', applySettings);
  addEventListener('popstate', applySettings);
}
