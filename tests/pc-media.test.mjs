import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlaylist, addItems, nextIndex, prevIndex, advance, removeAt, mediaKind, isMedia} from '../src/scripts/pc/media/playlist.mjs';

const three = () => { const p = createPlaylist(); addItems(p, [{ name: 'a' }, { name: 'b' }, { name: 'c' }]); return p; };

test('next advances, previous wraps, next stays on the last with repeat off', () => {
  const p = three();
  assert.equal(nextIndex(p), 1);
  assert.equal(prevIndex(p), 2); // previous wraps to the end
  p.index = 2;
  assert.equal(nextIndex(p), 2); // repeat off: stay on the last
  p.repeat = 'all';
  assert.equal(nextIndex(p), 0); // repeat all: wrap
});

test('advance honours repeat modes', () => {
  const p = three();
  p.index = 1;
  assert.equal(advance(p), 2); // off: forward
  p.repeat = 'all'; p.index = 2;
  assert.equal(advance(p), 0); // all: wrap on end
  p.repeat = 'one';
  assert.equal(advance(p), 2); // one: replay the same item
  p.repeat = 'off'; p.index = 2;
  assert.equal(advance(p), 2); // off: end on the last
});

test('removing items keeps the current index sensible', () => {
  const p = three();
  removeAt(p, 0); // remove earlier: b slides to index 0
  assert.deepEqual(p.items.map(i => i.name), ['b', 'c']);
  assert.equal(p.index, 0);
  removeAt(p, 1); // remove later: index unchanged
  assert.equal(p.index, 0);
  const q = three();
  q.index = 1;
  removeAt(q, 1); // remove current: next item (c) takes over
  assert.equal(q.index, 1);
  assert.equal(q.items[q.index].name, 'c');
  removeAt(q, 0); // remove the item before the current: c slides to index 0
  assert.equal(q.index, 0);
  assert.equal(q.items[q.index].name, 'c');
  removeAt(q, 0); // remove the last remaining (current) item
  assert.equal(q.index, -1);
  assert.equal(nextIndex(q), -1);
});

test('mediaKind prefers MIME, falls back to the extension', () => {
  assert.equal(mediaKind('x.bin', 'audio/mpeg'), 'audio');
  assert.equal(mediaKind('x.bin', 'video/mp4'), 'video');
  assert.equal(mediaKind('song.mp3'), 'audio');
  assert.equal(mediaKind('clip.MP4'), 'video');
  assert.equal(mediaKind('notes.txt'), null);
  assert.equal(mediaKind('x.mp3', 'application/pdf'), 'audio'); // odd MIME: name wins
  assert.ok(isMedia('a.flac') && isMedia('a.webm') && !isMedia('a.docx'));
});

test('mediaKind needs a real extension, not a name ending in one', () => {
  assert.equal(mediaKind('remov', ''), null);
  assert.equal(mediaKind('notes.txt-mp3', ''), null);
  assert.equal(mediaKind('song.MP3', ''), 'audio');
  assert.equal(mediaKind('clip.webm', ''), 'video');
});

// --- Fallback to libmedia's AVPlayer (src/scripts/pc/media/fallback.mjs, engine.mjs) ---
import { fallbackContainer, fallbackReason, FALLBACK_CONTAINERS } from '../src/scripts/pc/media/fallback.mjs';
import { decoderFile, wasmFor, DECODERS } from '../src/scripts/pc/media/engine.mjs';

const box = (type, payload) => {
  const out = new Uint8Array(8 + payload.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set([...type].map(c => c.charCodeAt(0)), 4);
  out.set(payload, 8);
  return out;
};
const text = value => new TextEncoder().encode(value);
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const EBML = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3);

test('containers browsers never open go straight to AVPlayer; the ones they open do not', () => {
  for (const name of ['film.avi', 'rec.TS', 'show.m2ts', 'old.mpg', 'disc.vob', 'clip.flv']) assert.ok(fallbackContainer(name), name);
  for (const name of ['film.mp4', 'film.mkv', 'clip.webm', 'song.mp3', 'tone.wav', 'movie.mov', 'noext']) assert.ok(!fallbackContainer(name), name);
  assert.ok(FALLBACK_CONTAINERS.every(ext => ext === ext.toLowerCase()));
});

test('fallbackReason names the audio codec browsers drop silently in Matroska', async () => {
  const mkv = codec => new File([join(EBML, text(`....Tracks....CodecID..V_MPEG4/ISO/AVC....CodecID..${codec}....`))], 'film.mkv');
  assert.equal(await fallbackReason(mkv('A_AC3')), 'AC-3');
  assert.equal(await fallbackReason(mkv('A_EAC3')), 'E-AC-3');
  assert.equal(await fallbackReason(mkv('A_DTS')), 'DTS');
  assert.equal(await fallbackReason(mkv('A_OPUS')), null, 'Opus in Matroska plays in the browser');
  assert.equal(await fallbackReason(mkv('A_AAC')), null);
});

test('fallbackReason finds the moov box in an MP4 even after a large mdat, and reads only its audio entry', async () => {
  const ftyp = box('ftyp', text('isom\0\0\0\0isomiso2'));
  const moov = codec => box('moov', box('trak', box('stsd', text(`\0\0\0\0\0\0\0\x01....${codec}....`))));
  const mdat = box('mdat', new Uint8Array(600 << 10)); // larger than the 256 KB head read
  assert.equal(await fallbackReason(new File([join(ftyp, mdat, moov('ac-3'))], 'film.mp4')), 'AC-3');
  assert.equal(await fallbackReason(new File([join(ftyp, moov('ec-3'), mdat)], 'film.mov')), 'E-AC-3');
  assert.equal(await fallbackReason(new File([join(ftyp, mdat, moov('dtsc'))], 'film.mp4')), 'DTS');
  assert.equal(await fallbackReason(new File([join(ftyp, mdat, moov('mp4a'))], 'film.mp4')), null, 'AAC plays in the browser');
  assert.equal(await fallbackReason(new File([join(ftyp, mdat)], 'film.mp4')), null, 'no moov: let the browser try');
});

test('fallbackReason sends AVI-like containers by name and leaves other files to the browser', async () => {
  assert.equal(await fallbackReason(new File([text('RIFF....AVI ')], 'film.avi')), 'container');
  assert.equal(await fallbackReason(new File([text('ID3....')], 'song.mp3')), null);
});

test('AVPlayer gets wasm only for the decoders WebPC ships, the resampler and the pitch stretcher', () => {
  assert.equal(decoderFile(173), '/pc/vendor/libmedia/decode/hevc.wasm');
  assert.equal(decoderFile(86019), '/pc/vendor/libmedia/decode/ac3.wasm');
  assert.equal(decoderFile(86020), '/pc/vendor/libmedia/decode/dca.wasm');
  assert.equal(decoderFile(65536), '/pc/vendor/libmedia/decode/pcm.wasm', 'the PCM range');
  assert.equal(decoderFile(65572), '/pc/vendor/libmedia/decode/pcm.wasm');
  assert.equal(decoderFile(86076), null, 'Opus is not shipped: files with it play in the browser');
  assert.equal(decoderFile(5), null, 'RealVideo is not shipped');
  assert.equal(wasmFor('resampler'), '/pc/vendor/libmedia/resample/resample.wasm');
  assert.equal(wasmFor('stretchpitcher'), '/pc/vendor/libmedia/stretchpitch/stretchpitch.wasm');
  assert.equal(wasmFor('encoder', 27), null, 'nothing else is fetched, so AVPlayer never reaches its CDN default');
  assert.deepEqual([...new Set(Object.values(DECODERS))].sort(), ['aac', 'ac3', 'dca', 'eac3', 'h263', 'h264', 'hevc', 'mp3', 'mpeg2video', 'mpeg4', 'msmpeg4', 'theora', 'wma', 'wmv']);
});

// --- prepare-media.mjs: pins and layout ---
import { mediaPins, decoderTarget } from '../scripts/pc/prepare-media.mjs';
import { loadCatalog } from '../scripts/catalog/catalog.mjs';

test('prepare-media takes every libmedia pin from the catalog and ships exactly the decoders the engine asks for', () => {
  const pins = mediaPins(loadCatalog());
  assert.equal(pins.player.url, `https://registry.npmjs.org/@libmedia/avplayer/-/avplayer-${pins.player.version}.tgz`);
  assert.match(pins.player.integrity, /^sha512-/);
  assert.equal(pins.polyfill.url, `https://cdn.jsdelivr.net/npm/@libmedia/cheap@${pins.polyfill.version}/dist/cheap-polyfill.js`);
  for (const file of pins.decoders) assert.match(file.url, /^https:\/\/raw\.githubusercontent\.com\/zhaohappy\/libmedia\/v[\d.]+\/dist\//);
  const shipped = new Set(pins.decoders.map(f => `/pc/vendor/libmedia/${decoderTarget(f.path)}`));
  const wanted = new Set([...new Set(Object.values(DECODERS))].map(name => `/pc/vendor/libmedia/decode/${name}.wasm`));
  wanted.add(decoderFile(65536)).add(wasmFor('resampler')).add(wasmFor('stretchpitcher'));
  assert.deepEqual([...shipped].sort(), [...wanted].sort(), 'every file getWasm can name ships, and nothing else');
});

test('decoderTarget drops the repo dist/ prefix', () => {
  assert.equal(decoderTarget('dist/decode/h264.wasm'), 'decode/h264.wasm');
  assert.equal(decoderTarget('dist/resample/resample.wasm'), 'resample/resample.wasm');
});
