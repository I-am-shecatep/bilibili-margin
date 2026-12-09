/**
 * MARGIN · Modal playback media utilities: findPrimaryVideo locates the real video element inside the player (including Shadow DOM / bwp-video);
 * ModalPlayback records playback state before minimization and resumes on restore. Reused by the modal, Listening Mode, and ad skipping.
 */
function mediaIn(root: ParentNode, scanShadowHosts: boolean): HTMLVideoElement | null {
  for (const video of root.querySelectorAll<HTMLVideoElement>('video, bwp-video')) {
    if (typeof video.pause === 'function' && typeof video.play === 'function' && typeof video.paused === 'boolean') return video;
  }
  if (root instanceof Element && root.shadowRoot) {
    const video = mediaIn(root.shadowRoot, true);
    if (video) return video;
  }
  // Only walk arbitrary hosts inside an identified player. A blocked watch page can be large.
  for (const host of root.querySelectorAll(scanShadowHosts ? '*' : 'bwp-video, bwp-player, bpx-player')) {
    if (!host.shadowRoot) continue;
    const video = mediaIn(host.shadowRoot, true);
    if (video) return video;
  }
  return null;
}

export function findPrimaryVideo(doc: Document): HTMLVideoElement | null {
  const player = doc.querySelector('.bpx-player-video-wrap') ?? doc.querySelector('#bilibili-player, .bpx-player-container, .bilibili-player');
  return mediaIn(player ?? doc, !!player);
}

type ModalMedia = Pick<HTMLMediaElement, 'paused' | 'ended' | 'currentSrc' | 'pause' | 'play'>;

export class ModalPlayback {
  private minimized = false;
  private resumeTarget?: { media: ModalMedia; src: string; key: string };

  pause(media: ModalMedia | null, key: string): void {
    if (!this.minimized && media && !media.paused && !media.ended) {
      this.resumeTarget = { media, src: media.currentSrc, key };
    }
    this.minimized = true;
    this.keepPaused(media);
  }

  keepPaused(media: ModalMedia | null): void {
    if (this.minimized && media && !media.paused) media.pause();
  }

  resume(media: ModalMedia | null, key: string): void {
    const target = this.resumeTarget;
    this.minimized = false;
    this.resumeTarget = undefined;
    if (media && media.paused && !media.ended && target?.media === media && target.src === media.currentSrc && target.key === key) {
      void Promise.resolve(media.play()).catch(() => { /* native autoplay policy */ });
    }
  }
}
