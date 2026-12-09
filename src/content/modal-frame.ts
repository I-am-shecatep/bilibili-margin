/**
 * MARGIN · In-modal inner script (modalFrame.js, injected into the watch-page iframe carrying ?margin_modal=1).
 * After validating the parent window origin and performing a one-time nonce handshake, it reports playback position to the parent via postMessage, keeps the video paused while minimized, and forwards Esc to close;
 * it also applies modal styles, HDR enhancement, and ad-chapter skipping.
 */
import { loadSettings, onSettingsChange, type Settings } from '../shared/settings';
import { trustedBiliOrigin } from '../shared/url';
import { parseVideoUrl, readModalMessage, VIDEO_PATH } from '../shared/video-modal';
import { findPrimaryVideo, ModalPlayback } from './modal-media';
import { setSponsorSkip } from './sponsor-skip';
import { WatchHdrPlayback } from './ui/watch-hdr';
import css from './modal-frame.css?inline';

function start(): void {
  if (window.top === window || window.parent !== window.top || !VIDEO_PATH.test(location.pathname)
    || new URLSearchParams(location.search).get('margin_modal') !== '1') return;
  let origin: string;
  try {
    const referrer = new URL(document.referrer);
    if (referrer.protocol !== 'https:' || referrer.username || referrer.password || !trustedBiliOrigin(referrer.origin)) return;
    origin = referrer.origin;
  } catch { return; }

  const parent = window.parent;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const playback = new ModalPlayback();
  const hdr = new WatchHdrPlayback();
  let nonce: string | undefined;
  let media: HTMLVideoElement | null = null;
  let hasTimeline = false;
  let mediaEvents: AbortController | undefined;
  let settings: Settings | undefined;
  let lastState = '';
  let ready = false;
  let failed = false;
  let missingTimer = 0;

  // Only the top-level extension script can query the background. The validated modal
  // session binds a one-use reply port to this video without granting the iframe other APIs.
  function fail(): void {
    if (failed) return;
    failed = true;
    parent.postMessage({ type: 'margin:modal-failed', nonce }, origin);
  }

  function report(force = false, hello = false): void {
    if (!media || media.error || !(media.readyState >= 1 || (media.localName === 'bwp-video'
      && (media.currentTime > 0 || Number.isFinite(media.duration) && media.duration > 0)))) {
      if (media?.error) fail();
      else if (ready) missingTimer = window.setTimeout(fail, 8000);
      ready = false;
      return;
    }
    clearTimeout(missingTimer);
    failed = false;
    const position = parseVideoUrl(location.href);
    if (!position) return;
    const t = Math.floor(media.currentTime);
    // Before Bilibili applies a requested start time, media.currentTime may still be zero.
    if (Number.isSafeInteger(t) && t >= 0 && (t || hasTimeline)) position.t = t;
    position.title = (document.querySelector('.video-title')?.textContent || document.title).trim().slice(0, 200);
    const state = JSON.stringify(position);
    if (force || !ready || state !== lastState) {
      parent.postMessage({ type: !ready || hello ? 'margin:modal-ready' : 'margin:modal-state', nonce, position }, origin);
      lastState = state;
      ready = true;
    }
  }

  function syncHdr(): void {
    if (!settings) return;
    const wrap = media?.closest<HTMLElement>('.bpx-player-video-wrap, .bpx-player-video-area, .bilibili-player-video') ?? null;
    hdr.sync(media, wrap, settings.hdrEnhance, settings.hdrStrength);
  }

  function syncMedia(): void {
    const next = findPrimaryVideo(document);
    if (next !== media) {
      mediaEvents?.abort();
      media = next;
      hasTimeline = false;
      if (media) {
        mediaEvents = new AbortController();
        const opts = { signal: mediaEvents.signal };
        for (const type of ['timeupdate', 'seeked', 'loadedmetadata', 'error', 'emptied']) media.addEventListener(type, () => {
          if (type === 'seeked' || media && (!media.paused || media.currentTime > 0)) hasTimeline = true;
          report();
        }, opts);
        media.addEventListener('play', () => playback.keepPaused(media), opts);
        playback.keepPaused(media);
      }
      syncHdr();
    }
  }

  function applySession(): void {
    const root = document.documentElement;
    const style = document.createElement('style');
    style.textContent = css;
    root.append(style);
    root.classList.add('margin-modal-frame');
    const system = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => {
      root.dataset.marginTheme = settings?.theme === 'light' || settings?.theme === 'dark' ? settings.theme : system.matches ? 'dark' : 'light';
    };
    const apply = (s: Settings) => {
      settings = s;
      setSponsorSkip(s.enabled && s.sponsorSkip);
      theme();
      root.classList.toggle('margin-rtx-compat', s.rtxCompat);
      syncHdr();
      hdr.refreshFrame();
    };
    theme();
    system.addEventListener('change', theme, { signal });
    const unsubscribe = onSettingsChange(apply);
    void loadSettings().then(s => { if (!signal.aborted && !settings) apply(s); }).catch(() => {});
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement || event.isComposing) return;
      if (event.composedPath().some(el => el instanceof Element && el.matches('input, textarea, [contenteditable]'))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      parent.postMessage({ type: 'margin:modal-escape', nonce }, origin);
    }, { capture: true, signal });
    const changed = () => { syncMedia(); report(); };
    window.addEventListener('popstate', changed, { signal });
    // Discover replacements after DOM activity. Empty error documents need no periodic tree walk.
    let dirty = true;
    const observer = new MutationObserver(() => { dirty = true; });
    observer.observe(root, { childList: true, subtree: true });
    const timer = window.setInterval(() => {
      if (dirty || (media && !media.isConnected)) { dirty = false; syncMedia(); }
      report();
    }, 750);
    signal.addEventListener('abort', () => {
      unsubscribe();
      setSponsorSkip(false);
      observer.disconnect();
      clearInterval(timer);
      clearTimeout(missingTimer);
      mediaEvents?.abort();
      hdr.stop();
      style.remove();
      root.classList.remove('margin-modal-frame', 'margin-rtx-compat');
      delete root.dataset.marginTheme;
    }, { once: true });
  }

  function close(): void {
    playback.pause(findPrimaryVideo(document), '');
    lifetime.abort();
  }
  window.addEventListener('message', event => {
    const msg = readModalMessage(event, parent, origin, nonce);
    if (!msg) return;
    if (msg.type === 'margin:modal-hello') {
      if (!nonce) {
        nonce = msg.nonce as string;
        applySession();
        window.addEventListener('pagehide', close, { signal, once: true });
      }
      syncMedia();
      report(true, true);
      return;
    }
    syncMedia();
    const position = parseVideoUrl(location.href);
    const key = position ? position.bvid + '/' + position.p : '';
    if (msg.type === 'margin:modal-pause') playback.pause(media, key);
    else if (msg.type === 'margin:modal-resume') playback.resume(media, key);
    else if (msg.type === 'margin:modal-close') { close(); return; }
    else if (msg.type !== 'margin:modal-request') return;
    report(true);
  }, { signal });
}

start();
