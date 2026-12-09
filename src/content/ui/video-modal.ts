/**
 * Video modal: plays Bilibili videos in-app via an iframe ("play in this window"), with minimize-to-dock, maximize-open-in-new-tab, and Esc / backdrop close.
 * Only one instance is mounted per ShadowRoot; opening locks page scrolling and contains focus, both returned on close.
 */
import { readModalMessage, readVideoPosition, VIDEO_ORIGIN, videoUrl, type VideoPosition } from '../../shared/video-modal';
import { findPrimaryVideo } from '../modal-media';
import { h, icon, ICONS } from '../dom';
import { toast } from './controls';
import { attachGlass, filtersIn } from './liquid-glass';
import { containModalFocus, hasModalFocus } from './modal-focus';

export interface VideoModalTarget {
  bvid: string;
  title?: string;
  p?: number;
  t?: number;
}

export interface VideoModalApi {
  el: HTMLElement;
  open(target: VideoModalTarget, trigger?: Node | null): boolean;
  minimize(): void;
  restore(): void;
  maximize(): void;
  close(): void;
  dispose(): void;
  isOpen(): boolean;
  isMinimized(): boolean;
}

const instances = new WeakMap<ShadowRoot, VideoModalApi>();

export function mountVideoModal(root: ShadowRoot, app: HTMLElement, onOpenChange?: (open: boolean) => void): VideoModalApi {
  const existing = instances.get(root);
  if (existing) return existing;
  const button = (cls: string, label: string, paths: string) =>
    h('button', { type: 'button', class: `vm-ctrl ${cls}`, title: label, 'aria-label': label }, icon(paths));
  const min = button('vm-ctrl-min', '最小化', '<path d="M5 15h14"/>');
  const max = button('vm-ctrl-max', '最大化，在新标签页打开', ICONS.arrow);
  const shut = button('vm-ctrl-close', '关闭', ICONS.close);
  const restoreBtn = button('vm-mini-restore', '还原播放窗口', ICONS.play);
  const title = h('span', { class: 'vm-title-text vm-mini-title' });
  const controls = h('div', { class: 'vm-controls', role: 'group', 'aria-label': '窗口控制' }, restoreBtn, min, max, shut);
  const topBar = h('div', { class: 'vm-top' }, title, controls);
  const statusText = h('span', { role: 'status' });
  const fallback = h('button', { type: 'button', class: 'ghost' }, '在新标签页打开');
  const status = h('div', { class: 'vm-loading' }, statusText, fallback);
  const wrap = h('div', { class: 'vm-frame-wrap' }, status);
  const panel = h('section', { class: 'vm-panel', role: 'dialog', 'aria-label': '当前窗口播放', tabindex: -1 }, topBar, wrap);
  const scrim = h('div', { class: 'vm-scrim' });
  const layer = h('div', { class: 'vm-layer', hidden: '', 'data-state': 'closed' }, scrim, panel);
  layer.inert = true;
  app.append(layer);

  let frame: HTMLIFrameElement | null = null;
  let position: VideoPosition | null = null;
  let nonce = '';
  let ready = false;
  let retry = 0, timeout = 0;
  let session: AbortController | null = null;
  let trigger: HTMLElement | null = null;
  let releaseFocus: (() => void) | null = null;
  let releaseGlass: (() => void) | null = null;
  const scrollLock = h('style', {}, 'html,body{overflow:hidden!important}');
  const post = (type: string) => frame?.contentWindow?.postMessage({ type, nonce }, VIDEO_ORIGIN);
  const stopWaiting = () => { clearInterval(retry); clearTimeout(timeout); };
  const hello = () => post('margin:modal-hello');

  function removeFrame(): void {
    if (!frame) return;
    post('margin:modal-close');
    frame.removeEventListener('load', waitForBridge);
    frame.src = 'about:blank';
    frame.remove();
    frame = null;
  }

  function failed(): void {
    stopWaiting();
    removeFrame();
    ready = false;
    statusText.textContent = '未能连接到播放器';
    status.hidden = fallback.hidden = false;
  }

  function waitForBridge(): void {
    stopWaiting();
    ready = false;
    status.hidden = false;
    fallback.hidden = true;
    statusText.textContent = '正在载入视频…';
    hello();
    retry = window.setInterval(hello, 300);
    timeout = window.setTimeout(failed, 8000);
  }

  function onMessage(event: MessageEvent): void {
    const message = readModalMessage(event, frame?.contentWindow ?? null, VIDEO_ORIGIN, nonce);
    if (!message) return;
    if (message.type === 'margin:modal-failed') { failed(); return; }
    if (message.type === 'margin:modal-escape') {
      if (hasModalFocus(layer) && !document.fullscreenElement) close();
      return;
    }
    if (message.type !== 'margin:modal-ready' && !(ready && message.type === 'margin:modal-state')) return;
    const next = readVideoPosition(message.position);
    if (!next) return;
    // Titles can arrive after the player or stay empty for the lifetime of a part.
    next.title ||= (position?.bvid === next.bvid && position.title) || next.bvid;
    position = next;
    title.textContent = title.title = next.title;
    if (message.type === 'margin:modal-ready') {
      stopWaiting();
      ready = true;
      status.hidden = true;
      post(api.isMinimized() ? 'margin:modal-pause' : 'margin:modal-resume');
    }
  }

  function expand(): void {
    layer.dataset.state = 'open';
    wrap.inert = false;
    panel.setAttribute('aria-modal', 'true');
    restoreBtn.hidden = true;
    min.hidden = false;
    (document.head ?? document.documentElement).append(scrollLock);
    releaseFocus = containModalFocus(layer, panel, close, true);
    onOpenChange?.(true);
  }

  function minimize(): void {
    if (!api.isOpen()) return;
    if (ready) post('margin:modal-pause');
    else failed(); // An unverified document cannot acknowledge pause.
    layer.dataset.state = 'minimized';
    wrap.inert = true;
    panel.removeAttribute('aria-modal');
    min.hidden = true;
    restoreBtn.hidden = false;
    scrollLock.remove();
    releaseFocus?.(); releaseFocus = null;
    restoreBtn.focus({ preventScroll: true });
    onOpenChange?.(false);
  }

  function restore(): void {
    if (!api.isMinimized()) return;
    expand();
    post('margin:modal-resume');
  }

  function maximize(): void {
    if (!position) return;
    // 'noopener' as a window feature also returns null on a successful open.
    // Detach the opener synchronously, before the new browsing context navigates.
    const opened = window.open(videoUrl(position), '_blank');
    if (opened) {
      opened.opener = null;
      close();
    } else {
      toast(app, '浏览器阻止了新标签页，请允许弹出窗口后重试');
    }
  }

  function close(): void {
    if (!session) return;
    const wasOpen = api.isOpen();
    removeFrame();
    session.abort(); session = null;
    stopWaiting();
    releaseGlass?.(); releaseGlass = null;
    position = null; nonce = ''; ready = false;
    layer.dataset.state = 'closed';
    layer.hidden = layer.inert = true;
    scrollLock.remove();
    releaseFocus?.(); releaseFocus = null;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    trigger = null;
    if (wasOpen) onOpenChange?.(false);
  }

  function open(target: VideoModalTarget, source?: Node | null): boolean {
    const next = readVideoPosition(target);
    if (!next || instances.get(root) !== api) return false;
    if (api.isMinimized() && position?.bvid === next.bvid && position.p === next.p && !next.t) {
      restore();
      return true;
    }
    close();
    trigger = source instanceof HTMLElement ? source : (root.activeElement ?? document.activeElement) as HTMLElement | null;
    position = next;
    title.textContent = title.title = next.title || next.bvid;
    document.dispatchEvent(new Event('margin:modal-open'));
    if (document.querySelector('.bpx-player-video-wrap, #bilibili-player, .bpx-player-container')) {
      findPrimaryVideo(document)?.pause();
    }
    layer.hidden = false;
    nonce = crypto.randomUUID();
    session = new AbortController();
    const options = { signal: session.signal };
    min.addEventListener('click', minimize, options);
    restoreBtn.addEventListener('click', restore, options);
    scrim.addEventListener('click', minimize, options);
    max.addEventListener('click', maximize, options);
    max.addEventListener('focus', () => post('margin:modal-request'), options);
    max.addEventListener('pointerenter', () => post('margin:modal-request'), options);
    fallback.addEventListener('click', maximize, options);
    shut.addEventListener('click', close, options);
    layer.addEventListener('keydown', event => {
      if (event.key === 'Escape' && api.isMinimized() && !document.fullscreenElement) {
        event.preventDefault(); event.stopImmediatePropagation(); close();
      }
    }, options);
    window.addEventListener('message', onMessage, options);
    frame = h('iframe', { class: 'vm-frame', title: '视频播放器', allow: 'autoplay; fullscreen', allowfullscreen: '',
      sandbox: 'allow-scripts allow-same-origin', tabindex: 0 });
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.src = videoUrl(next, true);
    frame.addEventListener('load', waitForBridge, options);
    wrap.prepend(frame);
    waitForBridge();
    expand();
    releaseGlass = attachGlass(controls, filtersIn(root), { profile: 'gradient', blur: 6, strength: .35 });
    return true;
  }

  const api: VideoModalApi = {
    el: layer, open, close, minimize, restore, maximize,
    isOpen: () => layer.dataset.state === 'open',
    isMinimized: () => layer.dataset.state === 'minimized',
    dispose() { if (instances.get(root) === api) { close(); layer.remove(); instances.delete(root); } },
  };
  instances.set(root, api);
  return api;
}

export function openVideoModal(target: VideoModalTarget, source?: Node | null): boolean {
  const root = source?.getRootNode();
  const owner = root instanceof ShadowRoot && instances.has(root) ? root :
    document.querySelector('#margin-watch-top, #margin-root')?.shadowRoot;
  return owner ? instances.get(owner)?.open(target, source) ?? false : false;
}
