/**
 * Player adapter for Listening Mode (content script): creates a same-origin sandbox iframe outside the viewport and lets only the child document navigate,
 * fully reusing Bilibili's native player (account checks, captions and danmaku all intact); injected CSS shows only the player area;
 * polls until the main video is ready before playing (8s timeout; revision guards against stale loads overwriting newer requests). Esc closes it; removing the iframe releases all media resources.
 */
import { findPrimaryVideo } from '../modal-media';
import { parseVideoUrl, videoUrl, type VideoPosition } from '../../shared/video-modal';

// Keep the site's player, account checks, captions and danmaku together. Only
// the child document navigates. Closing it releases all of its media resources.
export class ListeningPlayer {
  frame: HTMLIFrameElement | null = null;
  item: VideoPosition | null = null;
  private revision = 0;
  private pending: HTMLIFrameElement | null = null;

  async load(item: VideoPosition, volume: number, muted: boolean, onEscape: () => void) {
    const revision = ++this.revision;
    this.pending?.remove();
    const frame = document.createElement('iframe');
    this.pending = frame;
    frame.title = item.title || item.bvid;
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;height:360px;border:0';
    const url = new URL(videoUrl({...item, t: 0}));
    url.searchParams.set('autoplay', '0');
    frame.src = url.href;
    document.body.append(frame);
    try {
      for (let i = 0; i < 150; i++) {
        if (revision !== this.revision) return false;
        const doc = frame.contentDocument;
        const video = doc && findPrimaryVideo(doc);
        if (video && doc && parseVideoUrl(doc.URL)?.bvid === item.bvid) {
          video.volume = volume;
          video.muted = muted;
          if (video.error) break;
          if (video.readyState >= 1 || video.localName === 'bwp-video' && Number.isFinite(video.duration) && video.duration > 0) {
            const style = doc.createElement('style');
            style.textContent = `html,body{overflow:hidden!important;background:transparent!important}
              body{visibility:hidden!important}
              .bpx-player-container,#bilibili-player .bilibili-player,.bilibili-player{visibility:visible!important;position:fixed!important;inset:0!important;width:100%!important;height:100%!important;z-index:2147483647!important}
              html[data-margin-listen-cover] :is(.bpx-player-container,.bpx-player-primary-area,.bpx-player-video-area,.bpx-player-video-wrap,.bpx-player-video-perch){background:transparent!important}
              html[data-margin-listen-cover] :is(video,bwp-video,.bpx-player-control-wrap,.bpx-player-control-bottom){opacity:0!important}`;
            doc.documentElement.append(style);
            doc.addEventListener('keydown', event => {
              if (event.key === 'Escape' && !doc.fullscreenElement) { event.preventDefault(); onEscape(); }
            });
            let timeout = 0;
            try {
              await Promise.race([
                video.play(),
                new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error('播放超时')), 8000); }),
              ]);
            } finally { clearTimeout(timeout); }
            if (revision !== this.revision) return false;
            this.frame?.remove();
            this.frame = frame;
            this.item = item;
            this.pending = null;
            return true;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('未能载入原生播放器');
    } finally {
      if (frame !== this.frame) frame.remove();
      if (this.pending === frame) this.pending = null;
    }
  }

  close() {
    this.revision++;
    this.frame?.remove();
    this.pending?.remove();
    this.frame = this.pending = null;
    this.item = null;
  }
}
