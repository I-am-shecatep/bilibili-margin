/**
 * Wallpaper pointer-message protocol (shared): the background iframe is click-through; while a native scene is playing, page pointer coordinates
 * are normalized to u/v and sent to the wallpaper child window via postMessage (raf-throttled; listening is enabled only for native scenes).
 */
import type { StageToParentMessage } from './wallpaper';

/** The background iframe is click-through. Send hover coordinates while a native scene is playing. */
export function trackWallpaperPointer(frame: HTMLIFrameElement, targetOrigin: string) {
  let listening = false;
  let raf = 0;
  let x = 0;
  let y = 0;
  const send = () => {
    raf = 0;
    const rect = frame.getBoundingClientRect();
    if (!rect.width || !rect.height || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
    frame.contentWindow?.postMessage({
      margin: 'wp-pointer', u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height,
    }, targetOrigin);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || document.hidden) return;
    x = event.clientX;
    y = event.clientY;
    if (!raf) raf = requestAnimationFrame(send);
  };
  return (state?: Extract<StageToParentMessage, { margin: 'wp-state' }>) => {
    const active = state?.status === 'playing' && state.nativeScene === true;
    if (active === listening) return;
    listening = active;
    if (active) {
      window.addEventListener('pointermove', move, { passive: true, capture: true });
    } else {
      window.removeEventListener('pointermove', move, true);
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}
