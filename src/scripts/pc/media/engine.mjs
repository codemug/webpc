// The Media Player's playback engines behind one interface: the browser's own <video> element, or
// libmedia's AVPlayer (wasm decoders, served from /pc/vendor/libmedia/) for files the browser cannot
// play (see fallback.mjs). Both report through the same callbacks, so media.mjs and the WebPC Agent's
// media pack drive either one the same way. AVPlayer's scripts load the first time a file needs it.
//
// AVPlayer runs with enableWorker: false: WebPC is served without cross-origin isolation (GitHub
// Pages cannot send COOP/COEP), and with workers on, AVPlayer's demux start never resolves there.
// enableHardware: true lets it decode H.264, HEVC, VP9 and AV1 video with the browser's WebCodecs
// where it can; WebPC ships wasm decoders only for the codecs in DECODERS below.

const BASE = '/pc/vendor/libmedia/';

// FFmpeg AVCodecID -> the wasm decoder WebPC ships (libmedia's own player maps the same ids).
// MPEG-1 video arrives as id 2 and MP2 audio as 86017, which these decoders also play.
export const DECODERS = {
  1: 'mpeg2video', 2: 'mpeg2video', 4: 'h263', 19: 'h263', 20: 'h263', 12: 'mpeg4', 14: 'msmpeg4', 15: 'msmpeg4', 16: 'msmpeg4',
  17: 'wmv', 18: 'wmv', 71: 'wmv', 27: 'h264', 30: 'theora', 173: 'hevc',
  86016: 'mp3', 86017: 'mp3', 86018: 'aac', 86019: 'ac3', 86020: 'dca', 86056: 'eac3',
  86023: 'wma', 86024: 'wma', 86052: 'wma', 86053: 'wma', 86054: 'wma',
};
const PCM = [65536, 65572];

/** The wasm decoder file for an AVCodecID, or null when WebPC ships none. */
export function decoderFile(codecId) {
  const name = DECODERS[codecId] ?? (codecId >= PCM[0] && codecId <= PCM[1] ? 'pcm' : null);
  return name ? `${BASE}decode/${name}.wasm` : null;
}

/** AVPlayer's getWasm: decoders above, the resampler and the pitch stretcher; nothing else. */
export function wasmFor(type, codecId) {
  if (type === 'decoder') return decoderFile(codecId);
  if (type === 'resampler') return `${BASE}resample/resample.wasm`;
  if (type === 'stretchpitcher') return `${BASE}stretchpitch/stretchpitch.wasm`;
  return null;
}

let libmedia;
const script = src => new Promise((resolve, reject) => {
  const tag = document.createElement('script');
  tag.src = src;
  tag.onload = resolve;
  tag.onerror = () => reject(new Error(`could not load ${src}`));
  document.head.append(tag);
});
const loadLibmedia = () => (libmedia ??= script(`${BASE}cheap-polyfill.js`).then(() => script(`${BASE}avplayer/avplayer.js`)).then(() => window.AVPlayer));

// AVPlayerStatus values (packages/avplayer/src/AVPlayer.ts): 5 PLAYING (starting), 6 PLAYED (playing).
const STARTING = 5, PLAYING = 6;

// AVPlayer's getters throw until a file has opened (getDuration reads formatContext.streams), so
// reads of a player that failed to open report nothing rather than throw.
const safely = (read, fallback) => { try { return read(); } catch { return fallback; } };

/**
 * Create the engine. `video` is the page's <video>, `canvas` the element AVPlayer renders into,
 * `on` the callbacks { time, meta, play, pause, ended, error(message) }.
 */
export function createEngine({ video, canvas, on }) {
  let mode = 'native';
  let player = null;
  let volume = video.volume, muted = video.muted;

  video.addEventListener('timeupdate', () => mode === 'native' && on.time());
  video.addEventListener('loadedmetadata', () => mode === 'native' && on.meta());
  video.addEventListener('play', () => mode === 'native' && on.play());
  video.addEventListener('pause', () => mode === 'native' && on.pause());
  video.addEventListener('ended', () => mode === 'native' && on.ended());
  video.addEventListener('error', () => mode === 'native' && video.error && on.error(`MediaError code ${video.error.code}`, true));

  async function avplayer() {
    if (player) return player;
    const AVPlayer = await loadLibmedia();
    player = new AVPlayer({ container: canvas, getWasm: wasmFor, enableHardware: true, enableWorker: false });
    player.on('time', () => mode === 'libmedia' && on.time());
    player.on('loaded', () => mode === 'libmedia' && on.meta());
    player.on('played', () => mode === 'libmedia' && on.play());
    player.on('paused', () => mode === 'libmedia' && on.pause());
    player.on('ended', () => mode === 'libmedia' && on.ended());
    player.on('error', error => mode === 'libmedia' && on.error(String(error?.message ?? error), false));
    return player;
  }

  async function stopLibmedia() {
    if (player && mode === 'libmedia') await player.stop().catch(() => {});
  }

  return {
    get mode() { return mode; },
    /** Play `item` ({ name, url, blob }) natively, or in AVPlayer when `useLibmedia`. */
    async load(item, useLibmedia, play) {
      if (!useLibmedia) {
        await stopLibmedia();
        mode = 'native';
        canvas.hidden = true; video.hidden = false;
        video.src = item.url;
        if (play) await video.play().catch(() => {});
        return;
      }
      video.pause(); video.removeAttribute('src'); video.load();
      mode = 'libmedia';
      video.hidden = true; canvas.hidden = false;
      const p = await avplayer();
      await p.load(new File([item.blob], item.name));
      p.setVolume(muted ? 0 : volume);
      if (play) await p.play();
    },
    async play() {
      if (mode === 'native') return video.play();
      return player?.play();
    },
    pause() {
      if (mode === 'native') return video.pause();
      return player?.pause();
    },
    get paused() {
      if (mode === 'native') return video.paused;
      const status = safely(() => player?.getStatus(), null);
      return status !== STARTING && status !== PLAYING;
    },
    get currentTime() { return mode === 'native' ? video.currentTime : safely(() => Number(player?.currentTime ?? 0) / 1000, 0); },
    set currentTime(seconds) {
      if (mode === 'native') video.currentTime = seconds;
      else safely(() => player?.seek(BigInt(Math.max(0, Math.floor(seconds * 1000))))?.catch?.(() => {}), null);
    },
    /** Seek and resolve once the engine is there (AVPlayer seeks asynchronously). */
    async seek(seconds) {
      if (mode === 'native') { video.currentTime = seconds; return video.currentTime; }
      await safely(() => player?.seek(BigInt(Math.max(0, Math.floor(seconds * 1000)))), null)?.catch?.(() => {});
      return this.currentTime;
    },
    get duration() {
      if (mode === 'native') return video.duration;
      const ms = safely(() => Number(player?.getDuration?.() ?? 0), 0);
      return ms > 0 ? ms / 1000 : NaN;
    },
    get volume() { return volume; },
    set volume(value) { volume = value; video.volume = value; if (mode === 'libmedia' && !muted) player?.setVolume(value); },
    get muted() { return muted; },
    set muted(value) { muted = value; video.muted = value; if (mode === 'libmedia') player?.setVolume(value ? 0 : volume); },
    /** Stop playback and show nothing (the playlist emptied). */
    async clear() {
      await stopLibmedia();
      mode = 'native';
      canvas.hidden = true; video.hidden = false;
      video.removeAttribute('src'); video.load();
    },
  };
}
