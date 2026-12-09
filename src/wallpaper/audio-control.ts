/**
 * Wallpaper audio control channel (wallpaper-library page side): aggregates capture states from owner windows via BroadcastChannel
 * and drives the "connect / disconnect wallpaper audio" button, able to open or stop owner windows; the audio stream itself never passes through this page.
 */
export const CONTROL_CHANNEL = 'margin-wallpaper-capture-state';
export interface CaptureState { owner: string; connected: boolean; pending: boolean; label: string }
export type CaptureMessage = { type: 'query' } | { type: 'stop'; owner: string } | { type: 'state'; state: CaptureState };

/** Streaming audio stays in its own window. The library only controls the session. */
export function wireWallpaperAudio(button: HTMLButtonElement, status: (message: string) => void): void {
  const stateLabel = document.getElementById('wallpaperAudioState')!;
  const channel = new BroadcastChannel(CONTROL_CHANNEL);
  const owners = new Map<string, CaptureState>();
  let selected: CaptureState | undefined;
  function paint() {
    const sessions = [...owners.values()];
    selected = sessions.find(s => s.connected) ?? sessions[0];
    button.textContent = selected?.connected ? '断开壁纸音频' : selected?.pending ? '取消音频连接' : '连接壁纸音频';
    button.setAttribute('aria-pressed', String(!!selected?.connected));
    stateLabel.hidden = !selected;
    stateLabel.textContent = selected?.label || '';
  }
  channel.onmessage = ({ data }: MessageEvent<CaptureMessage>) => {
    if (data?.type !== 'state') return;
    if (data.state.connected || data.state.pending) owners.set(data.state.owner, data.state);
    else owners.delete(data.state.owner);
    paint();
  };
  const refresh = () => { channel.postMessage({ type: 'query' } satisfies CaptureMessage); };
  window.addEventListener('focus', refresh);
  window.addEventListener('pageshow', refresh);
  button.addEventListener('click', () => {
    if (selected) {
      const id = selected.owner;
      channel.postMessage({ type: 'stop', owner: id } satisfies CaptureMessage);
      // A closed or discarded capture window can no longer acknowledge the stop.
      window.setTimeout(() => { owners.delete(id); paint(); refresh(); }, 1200);
      return;
    }
    const owner = window.open('', 'margin-wallpaper-audio-controls', 'popup,width=420,height=260,resizable=yes');
    if (owner) {
      try {
        if (owner.location.href === 'about:blank') owner.location.replace(chrome.runtime.getURL('wallpaper-audio.html'));
        owner.focus();
      } catch {
        window.open(chrome.runtime.getURL('wallpaper-audio.html'), '_blank', 'noopener');
      }
    }
    status(owner ? '请在音频窗口选择共享来源，连接后可最小化窗口并关闭壁纸库。' : '请允许打开壁纸音频窗口后重试。');
  });
  refresh();
}
