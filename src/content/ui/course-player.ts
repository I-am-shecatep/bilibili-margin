/**
 * Course player (mall.bilibili.com/lesson): attaches picture-in-picture / wide / web-fullscreen
 * mode buttons to the XGPlayer control bar; wired by the course page entry courses.ts, whose MutationObserver uses coursePlayerChanged to decide when to re-mount.
 */
import { h, icon } from '../dom';

const wrapper = '[class*="_videoWrap_"]';
const controls = '.xg-right-grid';
const pipIcon = '<rect x="3" y="4" width="18" height="15" rx="2"/><rect x="12" y="11" width="10" height="8" rx="1.5" fill="currentColor" stroke="none"/>';
const wideIcon = '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="m8 9-3 3 3 3m8-6 3 3-3 3"/>';
const webIcon = '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 10V8h3m4 0h3v2m0 4v2h-3m-4 0H7v-2"/>';

/** Ignore XGPlayer's progress updates. Mount again if it replaces the video or its control grid. */
export function coursePlayerChanged(record: MutationRecord): boolean {
  if (!(record.target instanceof Element) || !record.target.closest(wrapper)) return true;
  if (record.type !== 'childList') return false;
  const target = `video, ${controls}, .xgplayer-controls`;
  return [...record.addedNodes, ...record.removedNodes].some(node =>
    node instanceof Element && (node.matches(target) || !!node.querySelector(target)))
    || [...record.removedNodes].some(node => node instanceof Element && node.classList.contains('margin-course-modes'));
}

export function bindCoursePlayer(root: HTMLElement) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const html = document.documentElement;
  const video = () => root.querySelector<HTMLVideoElement>(`${wrapper} video`);
  const status = h('span', { class: 'margin-course-mode-status', role: 'status', hidden: true });
  let notice = 0;
  let wide = false;
  let web = false;

  function syncButtons(): void {
    const media = video();
    pip.hidden = !document.pictureInPictureEnabled || !media?.requestPictureInPicture;
    pip.disabled = !media || media.readyState === HTMLMediaElement.HAVE_NOTHING || media.disablePictureInPicture;
    pip.setAttribute('aria-pressed', String(!!media && document.pictureInPictureElement === media));
    wideButton.setAttribute('aria-pressed', String(wide && !web));
    webButton.setAttribute('aria-pressed', String(web));
  }

  function setScreen(): void {
    if (web || wide) html.dataset.marginCourseScreen = web ? 'web' : 'wide';
    else delete html.dataset.marginCourseScreen;
    syncButtons();
  }

  function modeButton(label: string, type: string, shape: string, activate: () => void) {
    return h('button', { type: 'button', class: 'margin-course-mode', 'data-mode': type,
      'aria-label': label, title: label, 'aria-pressed': 'false', onclick: (event: Event) => {
        event.stopPropagation();
        activate();
      },
    }, icon(shape));
  }

  const pip = modeButton('画中画', 'pip', pipIcon, () => {
    const media = video();
    if (!media || pip.disabled) return;
    const transition = document.pictureInPictureElement === media ? document.exitPictureInPicture() : media.requestPictureInPicture();
    void transition.catch(() => {
      if (signal.aborted) return;
      status.textContent = '当前视频无法切换画中画';
      status.hidden = false;
      clearTimeout(notice);
      notice = window.setTimeout(() => { status.hidden = true; }, 2500);
    });
  });
  const wideButton = modeButton('宽屏模式', 'wide', wideIcon, () => {
    wide = web || !wide;
    web = false;
    setScreen();
  });
  const webButton = modeButton('网页全屏', 'web', webIcon, () => { web = !web; setScreen(); });
  const group = h('div', { class: 'margin-course-modes', role: 'group', 'aria-label': '播放模式' }, pip, wideButton, webButton, status);

  for (const event of ['loadedmetadata', 'emptied', 'enterpictureinpicture', 'leavepictureinpicture', 'fullscreenchange']) {
    root.addEventListener(event, syncButtons, { capture: true, signal });
  }
  group.addEventListener('keydown', event => {
    if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
  }, { signal });
  addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !web || document.fullscreenElement || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    web = false;
    setScreen();
  }, { capture: true, signal });

  return {
    sync(): void {
      const grid = root.querySelector(`${wrapper} ${controls}`);
      if (!grid) {
        if (!root.querySelector(wrapper)) { wide = web = false; setScreen(); }
        group.remove();
        return;
      }
      if (group.parentElement !== grid) {
        // XGPlayer's right grid is row-reverse, so insert after its existing fullscreen control.
        const fullscreen = grid.querySelector(':scope > .xgplayer-fullscreen');
        if (fullscreen) fullscreen.after(group);
        else grid.prepend(group);
      }
      syncButtons();
    },
    dispose(): void {
      lifetime.abort();
      clearTimeout(notice);
      delete html.dataset.marginCourseScreen;
      group.remove();
    },
  };
}
