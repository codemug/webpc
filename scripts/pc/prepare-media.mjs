// Prepare libmedia's AVPlayer for the Media Player (public/pc/vendor/libmedia/): the player's UMD
// build from the pinned @libmedia/avplayer npm tarball (sha512 integrity), cheap-polyfill.js from
// @libmedia/cheap (sha256), and the wasm decoders committed in zhaohappy/libmedia at the pinned tag
// (sha256 each). Every pin comes from catalog.yaml; downloads cache under node_modules/.cache/webpc/
// libmedia/, every digest is checked before anything is written, the tarball's paths are checked
// before extraction, and the output is staged, then swapped in. The LGPL-3.0 licence and a provenance
// note go to public/third-party/libmedia/. A fingerprint marker makes the run idempotent.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, rm, access, rename, readdir, copyFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { rowFingerprint, isUnsafeArchivePath } from './prepare-static-apps.mjs';
import { loadCatalog, isEnabled, appSources } from '../catalog/catalog.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const out = join(root, 'public/pc/vendor/libmedia');
const notices = join(root, 'public/third-party/libmedia');
const cache = join(root, 'node_modules/.cache/webpc/libmedia');

/** The three pins from the media app's catalog sources, with their download URLs (pure). */
export function mediaPins(catalog) {
  const [player] = appSources(catalog, 'media', 'npm-tarball', '@libmedia/avplayer');
  const [polyfill] = appSources(catalog, 'media', 'cdn-file', '@libmedia/cheap');
  const [decoders] = appSources(catalog, 'media', 'github-files');
  if (!player || !polyfill || !decoders) throw new Error('media: catalog.yaml needs the @libmedia/avplayer npm-tarball, the @libmedia/cheap cdn-file and the libmedia github-files sources');
  return {
    player: { ...player, url: `https://registry.npmjs.org/${player.package}/-/${player.package.split('/').pop()}-${player.version}.tgz` },
    polyfill: { ...polyfill, url: `https://cdn.jsdelivr.net/npm/${polyfill.package}@${polyfill.version}/${polyfill.file}` },
    decoders: Object.entries(decoders.files).map(([path, sha256]) => ({ path, sha256, url: `https://raw.githubusercontent.com/${decoders.repo}/${decoders.tag}/${path}` })),
    upstream: `https://github.com/${decoders.repo}/tree/${decoders.tag}`,
  };
}

/** Where a decoder file lands under public/pc/vendor/libmedia/: dist/decode/h264.wasm -> decode/h264.wasm (pure). */
export const decoderTarget = path => path.replace(/^dist\//, '');

const digest = (algorithm, bytes, encoding) => createHash(algorithm).update(bytes).digest(encoding);

// Cached download, checked against `check(bytes)` (which throws on a mismatch).
async function fetchPinned(name, url, check) {
  const file = join(cache, name);
  try { const bytes = await readFile(file); check(bytes); return bytes; } catch { /* not cached, or stale: download */ }
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`media: ${url} returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  check(bytes);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, bytes);
  return bytes;
}

async function prepare() {
  const catalog = loadCatalog(root);
  if (!isEnabled(catalog, 'media')) { console.log('Skipped media: disabled in catalog.yaml.'); return; }
  const pins = mediaPins(catalog);
  const fingerprint = rowFingerprint(await readFile(fileURLToPath(import.meta.url), 'utf8'), [JSON.stringify(pins)]);
  try {
    const installed = JSON.parse(await readFile(join(out, '.release.json'), 'utf8'));
    await access(join(out, 'avplayer', 'avplayer.js'));
    if (installed.fingerprint === fingerprint) { console.log(`libmedia ${pins.player.version} already prepared.`); return; }
  } catch { /* first build or changed pins: prepare below */ }

  const stage = `${out}.staging-${process.pid}`, extract = `${out}.extract-${process.pid}`;
  try {
    // 1. The player tarball: verify, check its paths, extract, keep dist/umd and the licence.
    const tgzName = `avplayer-${pins.player.version}.tgz`;
    await fetchPinned(tgzName, pins.player.url, bytes => {
      const actual = `sha512-${digest('sha512', bytes, 'base64')}`;
      if (actual !== pins.player.integrity) throw new Error(`media: ${pins.player.package} ${pins.player.version} integrity mismatch (got ${actual})`);
    });
    const tgz = join(cache, tgzName);
    const { stdout } = await exec('tar', ['-tzf', tgz]);
    const names = stdout.split('\n').filter(Boolean);
    if (names.some(isUnsafeArchivePath)) throw new Error('media: unsafe path in the @libmedia/avplayer tarball');
    await mkdir(extract, { recursive: true });
    await exec('tar', ['-xzf', tgz, '-C', extract]);
    const umd = join(extract, 'package', 'dist', 'umd');
    await mkdir(join(stage, 'avplayer'), { recursive: true });
    const bundle = await readdir(umd);
    if (!bundle.includes('avplayer.js')) throw new Error('media: dist/umd/avplayer.js is missing from the tarball; upstream changed');
    for (const name of bundle) if (name.endsWith('.js')) await copyFile(join(umd, name), join(stage, 'avplayer', name));

    // 2. cheap-polyfill.js (loaded before the player).
    const polyfill = await fetchPinned(`cheap-polyfill-${pins.polyfill.version}.js`, pins.polyfill.url, bytes => {
      if (digest('sha256', bytes, 'hex') !== pins.polyfill.sha256) throw new Error('media: cheap-polyfill.js sha256 mismatch');
    });
    await writeFile(join(stage, 'cheap-polyfill.js'), polyfill);

    // 3. The decoders, resampler and pitch stretcher.
    for (const file of pins.decoders) {
      const bytes = await fetchPinned(`${file.sha256}-${basename(file.path)}`, file.url, b => {
        if (digest('sha256', b, 'hex') !== file.sha256) throw new Error(`media: ${file.path} sha256 mismatch`);
      });
      const target = join(stage, decoderTarget(file.path));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }

    // 4. Licence and provenance.
    await mkdir(notices, { recursive: true });
    await copyFile(join(extract, 'package', 'COPYING.LGPLv3'), join(notices, 'COPYING.LGPLv3'));
    await writeFile(join(notices, 'WEBPC.txt'), [
      `libmedia ${pins.player.version} (AVPlayer), LGPL-3.0-or-later`,
      `Upstream: ${pins.upstream}`,
      `Player: ${pins.player.url} (${pins.player.integrity})`,
      `Polyfill: ${pins.polyfill.url} (sha256 ${pins.polyfill.sha256})`,
      ...pins.decoders.map(f => `Decoder: ${f.url} (sha256 ${f.sha256})`),
      'Unmodified. The Media Player plays a file in the browser\'s own <video> and hands the files the browser cannot play to AVPlayer (src/scripts/pc/media/engine.mjs), which loads these files from /pc/vendor/libmedia/ and nothing else: getWasm names every wasm file, so AVPlayer never falls back to its CDN. WebPC ships the decoders for codecs browsers cannot decode (HEVC, MPEG-1/2, MPEG-4 Part 2, MS-MPEG-4, H.263, WMV, Theora, AC-3, E-AC-3, DTS, WMA, PCM) plus H.264, AAC and MP3. See docs/webpc/media.md.',
      '',
    ].join('\n'));

    await writeFile(join(stage, '.release.json'), JSON.stringify({ version: pins.player.version, fingerprint }));
    await rm(out, { recursive: true, force: true });
    await rename(stage, out);
    console.log(`Prepared libmedia ${pins.player.version} (${pins.decoders.length} wasm files).`);
  } finally {
    await rm(stage, { recursive: true, force: true });
    await rm(extract, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await prepare();
