/**
 * Search page "play in this window": attaches a play button to search-result video cards and registers a context-menu item that plays in the video modal (video-modal).
 */
import { parseVideoUrl } from '../../shared/video-modal';
import { PLAY_HERE } from './card-play';
import type { ContextMenu } from './context-menu';
import { h, icon, ICONS } from '../dom';
import { openVideoModal } from './video-modal';
import { installRightDragGuard, isGestureContextMenu } from './gesture-guard';

const CARDS = '.bili-video-card, #margin-search-exact-results > li';
const BUTTON = 'margin-search-play';

function currentVideo(card: Element) {
  const link = card.querySelector<HTMLAnchorElement>('a.mx-cover, a[href*="/video/"]');
  const position = link && parseVideoUrl(link.href);
  if (!position) return null;
  const heading = card.querySelector('.bili-video-card__info--tit, .mx-title');
  return { ...position, title: heading?.getAttribute('title') || heading?.textContent?.trim() || position.bvid };
}

export function mountSearchPlayButtons(menu: ContextMenu, signal: AbortSignal): void {
  const attach = (card: Element) => {
    const existing = card.querySelector<HTMLElement>(`:scope > .${BUTTON}`);
    const video = currentVideo(card);
    if (!video) { existing?.remove(); return; }
    if (existing) return;
    const button = h('button', { class: BUTTON, type: 'button', title: PLAY_HERE, 'aria-label': PLAY_HERE }, icon(ICONS.play));
    button.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const current = currentVideo(card);
      if (current) openVideoModal(current, button);
    });
    card.append(button); // keep interactive controls outside the native or projected cover link
  };
  document.querySelectorAll(CARDS).forEach(attach);
  const observer = new MutationObserver(records => {
    const cards = new Set<Element>();
    for (const record of records) {
      const parentCard = (record.target as Element).closest?.(CARDS);
      if (parentCard) cards.add(parentCard);
      for (const node of record.addedNodes) if (node instanceof Element) {
        if (node.matches(CARDS)) cards.add(node);
        node.querySelectorAll(CARDS).forEach(card => cards.add(card));
      }
    }
    cards.forEach(attach);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
  installRightDragGuard();
  document.addEventListener('contextmenu', event => {
    if (isGestureContextMenu(event) || event.shiftKey || !(event.target instanceof Element)) return;
    const card = event.target.closest(CARDS);
    const button = card?.querySelector<HTMLButtonElement>(`:scope > .${BUTTON}`);
    if (!card || !button || !currentVideo(card)) return;
    event.preventDefault();
    const opener = event.target.closest<HTMLElement>('a,button') ?? button;
    menu.show(event.clientX, event.clientY, [{ label: PLAY_HERE, icon: ICONS.play, run: () => {
      const current = currentVideo(card);
      if (current) openVideoModal(current, opener);
    } }], opener);
  }, { signal });
  signal.addEventListener('abort', () => {
    observer.disconnect();
    document.querySelectorAll(`.${BUTTON}`).forEach(button => button.remove());
  }, { once: true });
}
