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
