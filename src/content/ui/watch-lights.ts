// Use the native light switch as the source of truth. The shade sits above
// the page's stacking contexts with a transparent opening over the player.
export function watchLights(): () => void {
  const shade = document.createElement('div');
  shade.id = 'margin-watch-shade';
  shade.setAttribute('aria-hidden', 'true');
  let docker: HTMLElement | null = null;
  let viewport: HTMLElement | null = null;
  let frame = 0;
  let events: AbortController | null = null;
  let disposed = false;

  function draw() {
    frame = 0;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    shade.style.left = rect.left + 'px';
    shade.style.top = rect.top + 'px';
    shade.style.width = rect.width + 'px';
    shade.style.height = rect.height + 'px';
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(draw); }
  const sizes = new ResizeObserver(schedule);
  function stop() {
    events?.abort();
    events = null;
    sizes.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    shade.remove();
    viewport = null;
  }
  function sync() {
    if (disposed) return;
    const next = docker?.classList.contains('bpx-state-light-off') && !document.fullscreenElement
      ? docker.querySelector<HTMLElement>('.bpx-player-video-area, .bpx-player-container') ?? docker.closest<HTMLElement>('.bpx-player-container') ?? docker
      : null;
    if (next === viewport) return;
    stop();
    if (!next) return;
    viewport = next;
    events = new AbortController();
    sizes.observe(next);
    document.addEventListener('scroll', schedule, { capture: true, passive: true, signal: events.signal });
    window.addEventListener('resize', schedule, { passive: true, signal: events.signal });
    draw();
    document.documentElement.append(shade);
  }
  const observer = new MutationObserver(sync);
  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('margin:page-dispose', () => {
    disposed = true;
    observer.disconnect();
    document.removeEventListener('fullscreenchange', sync);
    stop();
  }, { once: true });
  return () => {
    if (disposed) return;
    if (!docker?.isConnected) {
      observer.disconnect();
      docker = document.querySelector('.bpx-docker-major') ?? document.querySelector('.bpx-docker');
      if (docker) observer.observe(docker, { attributes: true, attributeFilter: ['class'] });
    }
    sync();
  };
}
