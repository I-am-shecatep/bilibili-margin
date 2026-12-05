import { WALLPAPER_AUDIO_CHANNEL } from '../shared/wallpaper';

/** Share frequency bands with the wallpaper stages. The captured stream stays on this page. */
export function wireWallpaperAudio(button: HTMLButtonElement, status: (message: string) => void): void {
  let stop: (() => void) | null = null;
  let request = 0;
  window.addEventListener('pagehide', () => { request++; stop?.(); });

  button.addEventListener('click', async () => {
    if (stop) {
      stop();
      status('已断开壁纸音频');
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      status('当前浏览器不支持共享标签页音频');
      return;
    }
    const attempt = ++request;
    button.disabled = true;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let channel: BroadcastChannel | undefined;
    let timer = 0;
    const cleanup = () => {
      clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (channel) { channel.postMessage(null); channel.close(); channel = undefined; }
      if (context && context.state !== 'closed') void context.close().catch(() => {});
      stop = null;
      button.setAttribute('aria-pressed', 'false');
      button.textContent = '连接壁纸音频';
    };
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      if (attempt !== request) { cleanup(); return; }
      const track = stream.getAudioTracks()[0];
      if (!track) {
        cleanup();
        status('所选来源没有音频。请选择正在播放的标签页，并勾选「共享音频」。');
        return;
      }
      stream.getVideoTracks().forEach(video => video.stop());
      context = new AudioContext();
      await context.resume();
      if (track.readyState === 'ended' || attempt !== request) { cleanup(); return; }
      const source = context.createMediaStreamSource(new MediaStream([track]));
      const stereo = context.createGain();
      stereo.channelCount = 2;
      stereo.channelCountMode = 'explicit';
      const split = context.createChannelSplitter(2);
      source.connect(stereo).connect(split);
      const analysers = [0, 1].map(side => {
        const analyser = context!.createAnalyser();
        analyser.fftSize = 2048;
        split.connect(analyser, side);
        return analyser;
      });
      const bins = new Uint8Array(analysers[0].frequencyBinCount);
      const bands = new Float32Array(128);
      const hzPerBin = context.sampleRate / analysers[0].fftSize;
      const maxHz = Math.min(20000, context.sampleRate / 2);
      const edges = Array.from({ length: 65 }, (_, i) =>
        Math.min(bins.length, Math.round(20 * (maxHz / 20) ** (i / 64) / hzPerBin)));
      channel = new BroadcastChannel(WALLPAPER_AUDIO_CHANNEL);
      timer = window.setInterval(() => {
        analysers.forEach((analyser, side) => {
          analyser.getByteFrequencyData(bins);
          for (let i = 0; i < 64; i++) {
            let peak = bins[edges[i]] || 0;
            for (let j = edges[i] + 1; j < edges[i + 1]; j++) peak = Math.max(peak, bins[j]);
            bands[side * 64 + i] = peak / 255;
          }
        });
        channel?.postMessage(bands);
      }, 40);
      stop = cleanup;
      track.addEventListener('ended', () => {
        if (stop !== cleanup) return;
        cleanup();
        status('音频共享已结束');
      }, { once: true });
      button.setAttribute('aria-pressed', 'true');
      button.textContent = '断开壁纸音频';
      status('壁纸已连接音频，使用期间请保持此壁纸库页面打开');
    } catch (error) {
      cleanup();
      status((error as DOMException).name === 'NotAllowedError'
        ? '未获音频共享授权，可再次连接并选择带声音的标签页。' : '音频连接失败，请重新选择音频来源。');
    } finally {
      button.disabled = false;
    }
  });
}
