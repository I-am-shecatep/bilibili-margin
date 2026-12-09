/**
 * Video card "Play in current window" button and page-level playback wiring: the button opens the video modal;
 * mountCardPlayback lets the page own the modal lifecycle, coordinating the background blur cap and sheet state.
 */
import type { BackgroundLayer } from '../bg/background';
import { h, icon, ICONS } from '../dom';
import { mountVideoModal, openVideoModal, type VideoModalTarget } from './video-modal';

export const PLAY_HERE = '在当前窗口播放';
export const playTargets = new WeakMap<HTMLButtonElement, VideoModalTarget>();

export function cardPlayButton(target: VideoModalTarget): HTMLButtonElement {
  const button = h('button', { type: 'button', class: 'card-play', title: PLAY_HERE,
    'aria-label': target.title ? `${PLAY_HERE}：${target.title}` : PLAY_HERE }, icon(ICONS.play));
  button.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    openVideoModal(target, button);
  });
  playTargets.set(button, target);
  return button;
}

/** The page owns the modal, its background cap, and any native controls mounted alongside it. */
export function mountCardPlayback(root: ShadowRoot, app: HTMLElement, bg: BackgroundLayer, onIdle?: () => void): AbortSignal {
  const lifetime = new AbortController();
  const sync = () => {
    const open = !!app.querySelector('.sheet-layer[data-open="true"], .vm-layer[data-state="open"]');
    app.classList.toggle('sheeted', open);
    if (!open && !lifetime.signal.aborted) onIdle?.();
  };
  const modal = mountVideoModal(root, app, open => {
    bg.cap(open ? 24 : 0, 'video-modal');
    sync();
  });
  app.addEventListener('margin:sheet', sync, { signal: lifetime.signal });
  const dispose = () => { lifetime.abort(); modal.dispose(); };
  document.addEventListener('margin:page-dispose', dispose, { signal: lifetime.signal });
  addEventListener('pagehide', event => {
    if (event.persisted) modal.close();
    else dispose();
  }, { signal: lifetime.signal });
  return lifetime.signal;
}
