# WebPC Media Player

The Media Player is a WebPC-native app at `/pc/apps/media/` for local audio and video. It plays a
file in the browser's own `<video>` element when it can, and in [libmedia](https://github.com/zhaohappy/libmedia)'s
AVPlayer (wasm decoders built from FFmpeg) when it cannot. No server is involved.

## Open sources

- **Open…** — a file input (multiple, `audio/*,video/*`).
- **Drag and drop** — drop files anywhere on the player area.
- **Open from Files** — lists the audio and video files in the Files app's OPFS storage (`webpc-files/`,
  including subfolders) by **reusing `src/scripts/pc/files/store.mjs` read-only**: it only calls `list()`
  and `read()`, never writes, renames or deletes. Clicking a row plays it through a fresh object URL.

Files that are neither audio nor video (by MIME type, then extension) are skipped with a visible message.

## Player

- Playlist with previous/next, repeat **off / all / one**, and per-item removal; the current item is
  highlighted. The playlist is runtime-built, so its row styles live in a contained `<style is:global>`
  block (Astro scoped styles do not reach innerHTML-built rows — see the Files app).
- Transport: play/pause, seek bar, current time and duration, volume and mute. Volume is remembered in
  `localStorage 'pc:media:volume'`. Fullscreen for the stage.
- Keyboard: Space play/pause, ←/→ seek 5 s, ↑/↓ volume, N/P next/previous, M mute, F fullscreen, with
  visible focus states.
- `navigator.mediaSession` metadata plus play/pause/previous/next handlers, where supported.
- Unsupported codecs surface the `MediaError` code in the status line and the player skips to the next
  item.
- Object URLs are revoked when their item is removed or the playlist empties.

## Formats the browser cannot play (libmedia)

`src/scripts/pc/media/engine.mjs` puts both engines behind one interface (load, play, pause, seek,
volume, mute, state), so the transport, keyboard and the WebPC Agent's media pack drive either one.
`src/scripts/pc/media/fallback.mjs` decides, before playing, which files go to AVPlayer:

- **Containers browsers never open**: AVI, MPEG-TS (`.ts`, `.m2ts`, `.mts`), MPEG-PS (`.mpg`, `.vob`)
  and FLV. Chrome rejects them with `DEMUXER_ERROR_COULD_NOT_OPEN`.
- **Matroska or MP4 with AC-3, E-AC-3 or DTS audio.** Chrome opens these and plays the picture with no
  sound and no error (`webkitAudioDecodedByteCount` stays 0), so the header is read first: the
  Matroska `CodecID` strings in the first 256 KB, or the MP4 `moov` box (found by walking the
  top-level boxes, so a `moov` after a large `mdat` is found too).

Everything else plays in `<video>`; a MediaError there retries the file in AVPlayer once, and a file
neither engine opens is skipped with a message, as before. The status line says when, and why, the
built-in decoders play a file.

AVPlayer runs with `enableWorker: false`: WebPC is served without cross-origin isolation (GitHub Pages
cannot send COOP/COEP headers), and with workers on, AVPlayer's demux pipeline never starts there.
Decoding then runs in the Media Player's window, so a large video works harder than in `<video>`.
`enableHardware: true` lets it decode H.264 and HEVC video with the browser's WebCodecs where it can.

**What ships** (`scripts/pc/prepare-media.mjs`, about 12 MB, pins in `catalog.yaml`): the player's UMD
build from `@libmedia/avplayer`, `cheap-polyfill.js` from `@libmedia/cheap`, and the baseline wasm
decoders committed in the libmedia repo at the pinned tag (its releases carry no files), each pinned by
SHA-256 through the `github-files` source type. Only the codecs browsers cannot decode ship (HEVC,
MPEG-1/2, MPEG-4 Part 2, MS-MPEG-4, H.263, WMV, Theora, AC-3, E-AC-3, DTS, WMA, PCM), plus H.264, AAC and
MP3, which those files usually carry. `getWasm` names every file AVPlayer may load, so it never falls
back to its jsDelivr default. LGPL-3.0; the licence and the pinned URLs are in
`public/third-party/libmedia/`.

**Not covered**: WMV and WMA in their own ASF container (`.wmv`, `.wma`; libmedia has no ASF demuxer,
though the codecs play inside AVI or MKV), RealMedia, and AVPlayer files whose audio is Opus, Vorbis or
FLAC (those decoders are not shipped; Matroska with them plays in `<video>`). TrueHD audio plays silent
in both engines.

**Checked** in headless Chrome on the built site, opened through the file input: WAV, WebM (AV1 and
Opus) and MKV (H.264 and FLAC) play in `<video>`; MKV with HEVC and AC-3, MKV with H.264 and DTS, MP4
with H.264 and AC-3, AVI (MPEG-4 and MP3; MS-MPEG-4 and WMA), MPEG-TS (MPEG-2 and AC-3) and MPEG-1 `.mpg`
(MP2 audio) play in AVPlayer with time advancing and no off-site request; a `.wmv` is skipped with the
message. Pause, seek, volume and the close hook work on an AVPlayer file, and the eight media journeys
pass their oracle runs.

## Closing behaviour

Closing a WebPC window only **hides** its iframe (`desktop.js`), so a naïve close would keep audio playing.
`window.pcBeforeClose` therefore **pauses playback and returns true**, and playback also pauses on
`pagehide`. The theme follows the desktop's `pc:theme` message and both themes are verified.
