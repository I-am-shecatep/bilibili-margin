// The audio rendering clock continues while a background page's DOM timers are throttled.
// No samples leave this worklet and its output stays silent.
class WallpaperAudioClock extends AudioWorkletProcessor {
  nextFrame = 0;

  process() {
    if (currentFrame >= this.nextFrame) {
      this.port.postMessage(null);
      this.nextFrame = currentFrame + Math.round(sampleRate / 25);
    }
    return true;
  }
}

registerProcessor('wallpaper-audio-clock', WallpaperAudioClock);
