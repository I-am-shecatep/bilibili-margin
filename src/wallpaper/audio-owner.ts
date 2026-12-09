/**
 * Wallpaper audio-capture owner page (wallpaper-audio.html entry): holds the tabCapture audio session
 * within this window (the audio stream never leaves this page), broadcasts its connection state over BroadcastChannel under an owner id,
 * and answers query/stop requests from other pages; on pagehide it releases the session and announces itself offline, ensuring a single owner at a time.
 */
import { wireAudioCapture } from './audio-input';
import { CONTROL_CHANNEL, type CaptureMessage } from './audio-control';

const button = document.querySelector<HTMLButtonElement>('#wallpaperAudioBtn')!;
const status = document.getElementById('status')!;
const channel = new BroadcastChannel(CONTROL_CHANNEL);
const owner = crypto.randomUUID();
let current = { owner, connected: false, pending: false, label: '' };
const notify = () => channel.postMessage({ type: 'state', state: current } satisfies CaptureMessage);
const stop = wireAudioCapture(button, message => { status.textContent = message; }, (phase, text) => {
  current = { owner, connected: phase === 'connected', pending: phase === 'pending', label: text };
  notify();
});
channel.onmessage = ({ data }: MessageEvent<CaptureMessage>) => {
  if (data?.type === 'query') notify();
  if (data?.type === 'stop' && data.owner === owner) stop();
};
window.addEventListener('pagehide', () => {
  current = { owner, connected: false, pending: false, label: '' };
  notify();
});
notify();
