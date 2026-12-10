// Media pack: drive the Media Player app (src/scripts/pc/apps/media.mjs). The app runs directly
// in its utility page (kind iframe in catalog.yaml, no inner iframe; pcHost.appWindow('media')
// resolves the page's own window). The app plays a file in the browser's <video> or, when the
// browser cannot play it, in libmedia's AVPlayer (src/scripts/pc/media/engine.mjs), so this pack
// drives the app's window.webpcMedia surface, which covers both: openBytes(name, bytes) adds a
// file to the playlist and plays it like Open from Files, plus play, pause, seek(seconds) and
// state(). Volume goes through #media-volume (a 0..1 range whose input event runs the app's
// setVolume, which clamps and saves to localStorage pc:media:volume); the playlist is #media-list
// (li[data-i] rows with a .mp-name, the selected row carrying class "sel"). Programmatic play()
// can be blocked by the real-browser autoplay policy (media.mjs addEntries), so play_file reports
// the live playing state plus a note instead of failing.
import { ToolError } from '../../../src/apps/ai-agent/runtime/args.mjs';
import { mediaKind } from '../../../src/scripts/pc/media/playlist.mjs';

const APP = 'media';
const NEEDS = ['host', 'app:media'];
const NOT_HERE = 'The Media Player is not available here (WebPC Agent is not running inside WebPC).';

// Gate on ctx.host (needs: ['host', 'app:media']), then turn host rejections, which carry a
// code (unknown_app, not_open, not_iframe, timeout, invalid_argument), and Files readBytes
// rejections (not_found, not_a_file, too_large) into a ToolError.
const call = (ctx, fn) => {
  if (!ctx.host) throw new ToolError('not_available', NOT_HERE, '');
  return Promise.resolve()
    .then(() => fn(ctx.host))
    .catch(error => {
      if (error instanceof ToolError) throw error;
      throw new ToolError(error.code || 'app_error', error.message, '');
    });
};

// The appWindow result is the media page window itself (no inner iframe); its webpcMedia surface
// is set when media.mjs runs.
const page = host => host.appWindow(APP);
const player = async host => {
  const media = (await page(host)).webpcMedia;
  if (!media) throw new ToolError('app_error', 'the Media Player has not finished opening; try again in a moment', '');
  return media;
};

export const pack = { id: APP, title: 'Media Player' };

export const tools = [
  {
    name: 'media.play_file',
    purpose: 'Play an audio or video file from the Files app in the Media Player.',
    when: 'Use when the user wants to play, open or listen to an audio or video file.',
    params: { path: { type: 'path', required: true, description: 'The file path in the Files app, e.g. /music/tune.mp3' } },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { path: '/music/tune.mp3' }, says: 'Play this song' }],
    // readBytes (src/apps/ai-agent/runtime/files-ctx.mjs:64) gives the bytes; mediaKind
    // (src/scripts/pc/media/playlist.mjs, the app's own type check) gates the format. openBytes
    // adds the file to the playlist and plays it in whichever engine can. A play() the autoplay
    // policy rejects is reported as playing false plus a note, not an error.
    run: async (args, ctx) => call(ctx, async host => {
      const read = ctx.files?.readBytes;
      if (typeof read !== 'function') throw new ToolError('not_available', 'the Files tools are not enabled here, so no file can be played', '');
      let file;
      try { file = await read(args.path); }
      catch (error) {
        // A wrong path (the model guesses /tmp/tune.wav for /music/tone-440hz-2s.wav) points at
        // files.find instead of dead-ending (lfm3-1.7b media-05/08).
        if (error?.code === 'not_found' || error?.code === 'not_a_file' || /does not exist|not a file/i.test(error?.message ?? '')) throw new ToolError('not_found', String(error?.message ?? 'the file was not found'), 'call_tool tool=files.find query=<query>');
        throw error;
      }
      const kind = mediaKind(file.name);
      if (!kind) throw new ToolError('invalid_argument', `"${file.name}" is not an audio or video file`, '');
      const media = await player(host);
      await media.openBytes(file.name, file.bytes);
      const { playing } = media.state();
      const note = playing ? null : 'autoplay was blocked by the browser; click the Play button in the Media app to hear it';
      return { name: file.name, kind, playing, ...(note ? { note } : {}) };
    }),
  },
  {
    name: 'media.pause',
    purpose: 'Pause the media that is playing.',
    when: 'Use when the user wants playback to stop for a while.',
    params: {},
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: {}, says: 'Pause the music' }],
    // The app's own pause path (media.mjs toggle()) is the engine's pause.
    run: async (args, ctx) => call(ctx, async host => {
      const media = await player(host);
      await media.pause();
      return { paused: true };
    }),
  },
  {
    name: 'media.seek',
    purpose: 'Move playback to a position in seconds.',
    when: 'Use when the user wants to jump forward or back in the media.',
    params: { seconds: { type: 'number', required: true, min: 0, description: 'The position in seconds to move to' } },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { seconds: 30 }, says: 'Jump to 30 seconds' }],
    // The app's own seek path is the engine's currentTime (media.mjs seek input). The media must
    // be loaded first: without metadata the duration is not known and a seek is dropped.
    run: async (args, ctx) => call(ctx, async host => {
      const media = await player(host);
      const { duration } = media.state();
      if (!Number.isFinite(duration) || duration <= 0) throw new ToolError('app_error', 'no media is loaded yet; play a file first', '');
      if (args.seconds < 0 || args.seconds > duration) throw new ToolError('invalid_argument', `seconds must be between 0 and the media length (${Math.floor(duration)} s)`, '');
      return { time: await media.seek(args.seconds) };
    }),
  },
  {
    name: 'media.volume',
    purpose: 'Set the playback volume, 0 to 100 percent.',
    when: 'Use when the user wants it louder or softer.',
    params: { percent: { type: 'integer', required: true, min: 0, max: 100, description: 'The volume in percent' } },
    effect: 'change',
    needs: NEEDS,
    examples: [{ args: { percent: 35 }, says: 'Set the volume to 35 percent' }],
    // Drive the app's own volume input (0..1, media.mjs:87): set its value and fire input, so
    // the app's setVolume clamps and saves the volume to localStorage the way a user's slider
    // would.
    run: async (args, ctx) => call(ctx, async host => {
      const win = await page(host);
      const media = await player(host);
      const vol = win.document.getElementById('media-volume');
      vol.value = String(args.percent / 100);
      vol.dispatchEvent(new win.Event('input'));
      return { volume: media.state().volume };
    }),
  },
  {
    name: 'media.status',
    purpose: 'Report what is playing, where, and the playlist.',
    when: 'Use when the user asks what is playing, or before controlling playback.',
    params: {},
    effect: 'read',
    needs: NEEDS,
    examples: [{ args: {}, says: 'What is playing?' }],
    // Live state only: the app's state() for name, position, duration, volume and mute (from
    // whichever engine plays), and #media-list rows for the playlist (media.mjs renderList:
    // li[data-i] with .mp-name, the selected row carrying class "sel").
    run: async (args, ctx) => call(ctx, async host => {
      const win = await page(host);
      const { title, playing, time, duration, volume, muted } = (await player(host)).state();
      const rows = [...win.document.querySelectorAll('#media-list li[data-i]')];
      return {
        title, playing, time, duration, volume, muted,
        playlist: rows.map(row => ({ name: row.querySelector('.mp-name')?.textContent ?? '', current: /(^|\s)sel(\s|$)/.test(row.className) })),
      };
    }),
  },
];
