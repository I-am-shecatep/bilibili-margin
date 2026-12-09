/**
 * Wallpaper audio input (wallpaper-audio.html owner-window side): captures tab audio via getDisplayMedia,
 * splits it into 64 logarithmic frequency bands with stereo AnalyserNodes, and broadcasts spectrum data via BroadcastChannel (the raw stream is never broadcast);
 * navigator.locks guarantees only one owner window at a time.
 */
import { WALLPAPER_AUDIO_CHANNEL } from '../shared/wallpaper';

/** The rendering thread clocks the analysers even when the library tab is in the background. */
function streamSpectrum(
  context: AudioContext, track: MediaStreamTrack, channel: BroadcastChannel, onSound: (heard: boolean) => void, signal: AbortSignal,
): AudioWorkletNode {
  const source = context.createMediaStreamSource(new MediaStream([track]));
  const stereo = context.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  const split = context.createChannelSplitter(2);
  source.connect(stereo).connect(split);
  const clock = new AudioWorkletNode(context, 'wallpaper-audio-clock', { numberOfInputs: 2 });
  const analysers = [0, 1].map(side => {
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    split.connect(analyser, side);
    analyser.connect(clock, 0, side);
    return analyser;
  });
  // The processor leaves its output buffer at zero, so the shared audio never echoes.
  clock.connect(context.destination);

  const bins = new Uint8Array(analysers[0].frequencyBinCount);
  const bands = new Float32Array(128);
  const hzPerBin = context.sampleRate / analysers[0].fftSize;
  const maxHz = Math.min(20000, context.sampleRate / 2);
  const edges = Array.from({ length: 65 }, (_, i) =>
    Math.min(bins.length, Math.round(20 * (maxHz / 20) ** (i / 64) / hzPerBin)));
  let lastSound = -Infinity;
  const silence = () => {
    lastSound = -Infinity;
    onSound(false);
    channel.postMessage(null);
  };
  track.addEventListener('mute', silence, { signal });
  context.addEventListener('statechange', () => {
    if (context.state !== 'running') silence();
  }, { signal });
  clock.port.onmessage = () => {
    if (signal.aborted || track.muted || track.readyState !== 'live' || context.state !== 'running') return;
    let loudest = 0;
    analysers.forEach((analyser, side) => {
      analyser.getByteFrequencyData(bins);
      for (let i = 0; i < 64; i++) {
        let peak = bins[edges[i]] || 0;
        for (let j = edges[i] + 1; j < edges[i + 1]; j++) peak = Math.max(peak, bins[j]);
        loudest = Math.max(loudest, peak);
        bands[side * 64 + i] = peak / 255;
      }
    });
    const now = performance.now();
    if (loudest >= 8) lastSound = now;
    onSound(now - lastSound < 1200);
    channel.postMessage(bands);
  };
  return clock;
}

/** Only one library window publishes audio. Stages receive frequency bands, never the capture stream. */
export type CapturePhase = 'idle' | 'pending' | 'connected';

export function wireAudioCapture(button: HTMLButtonElement, status: (message: string) => void,
  changed: (phase: CapturePhase, label: string) => void): () => void {
  const audioState = document.getElementById('wallpaperAudioState')!;
  const displaySound = (heard: boolean) => {
    const label = heard ? '正在接收声音' : '等待音源播放';
    if (audioState.textContent !== label) {
      audioState.textContent = label;
      changed('connected', label);
    }
  };
  let active: AbortController | undefined;
  window.addEventListener('pagehide', () => active?.abort());

  button.addEventListener('click', async () => {
    if (active) {
      active.abort();
      status('已断开壁纸音频');
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      status('当前浏览器不支持共享标签页音频');
      return;
    }
    const session = new AbortController();
    const { signal } = session;
    active = session;
    button.textContent = '取消音频连接';
    changed('pending', '等待选择音源');
    const stopped = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));

    const capture = async () => {
      const options = {
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include', selfBrowserSurface: 'exclude',
      };
      const stream = await navigator.mediaDevices.getDisplayMedia(options);
      let context: AudioContext | undefined;
      let channel: BroadcastChannel | undefined;
      let clock: AudioWorkletNode | undefined;
      const cleanup = () => {
        if (clock) { clock.port.onmessage = null; clock.port.close(); clock.disconnect(); clock = undefined; }
        if (channel) { channel.postMessage(null); channel.close(); channel = undefined; }
        stream.getTracks().forEach(track => track.stop());
        if (context) { void context.close().catch(() => {}); context = undefined; }
      };
      signal.addEventListener('abort', cleanup, { once: true });
      try {
        if (signal.aborted) return;
        const track = stream.getAudioTracks()[0];
        if (!track) {
          status('所选来源没有音频。请选择正在播放的标签页，并勾选「共享音频」。');
          return;
        }
        stream.getVideoTracks().forEach(video => video.stop());
        const ended = () => { status('音频共享已结束'); session.abort(); };
        track.addEventListener('ended', ended, { once: true, signal });
        if (track.readyState === 'ended') { ended(); return; }
        const audio = new AudioContext();
        context = audio;
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden && audio.state === 'suspended') void audio.resume().catch(() => {});
        }, { signal });
        await Promise.all([audio.resume(), audio.audioWorklet.addModule('wallpaper-audio-clock.js')]);
        if (signal.aborted) return;
        channel = new BroadcastChannel(WALLPAPER_AUDIO_CHANNEL);
        clock = streamSpectrum(audio, track, channel, displaySound, signal);
        clock.addEventListener('processorerror', () => {
          status('频谱采集已中断，请重新连接壁纸音频');
          session.abort();
        }, { once: true, signal });
        displaySound(false);
        audioState.hidden = false;
        button.setAttribute('aria-pressed', 'true');
        button.textContent = '断开壁纸音频';
        status('壁纸已连接音频，使用期间可最小化此窗口并关闭壁纸库');
        await stopped;
      } finally {
        signal.removeEventListener('abort', cleanup);
        cleanup();
      }
    };

    try {
      await navigator.locks.request(WALLPAPER_AUDIO_CHANNEL, { ifAvailable: true }, async lock => {
        if (signal.aborted) return;
        if (!lock) {
          status('另一个音频窗口正在共享音频。请先在壁纸库断开当前来源。');
          return;
        }
        // A picker can remain unanswered, even when this document is cached. Release the
        // owner immediately on cancel; capture() stops any stream that arrives afterwards.
        await Promise.race([capture(), stopped]);
      });
    } catch (error) {
      if (!signal.aborted) status((error as DOMException).name === 'NotAllowedError'
        ? '未获音频共享授权，可再次连接并选择带声音的标签页。' : '音频连接失败，请重新选择音频来源。');
    } finally {
      session.abort();
      active = undefined;
      audioState.hidden = true;
      audioState.textContent = '';
      button.disabled = false;
      button.setAttribute('aria-pressed', 'false');
      button.textContent = '连接壁纸音频';
      changed('idle', '');
    }
  });
  return () => active?.abort();
}
