// Prepare prebuilt static web apps into public/pc/vendor/<id>/; the table below is the extension point.
// Pins come from catalog.yaml (version = tag minus a leading v, url, sha256, licence pin):
// no row hard-codes a version, URL or checksum. Reuse rules from prepare-cyberchef.mjs /
// prepare-craft.mjs: verify the digest before extraction, reject unsafe archive paths, stage
// then swap, keep licence files in public/third-party/<id>/.
// The skip marker also carries a fingerprint (hash of this file's source plus the row's injected file),
// so preparer or tweak changes force a re-preparation.
import { mkdir, readFile, writeFile, rename, rm, readdir, copyFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Script } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadCatalog, appSources, isEnabled } from '../catalog/catalog.mjs';
import { SYSTEMS as EMULATORJS_SYSTEMS } from './emulatorjs/systems.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cache = join(root, 'node_modules/.cache/webpc/static');
const preparerSource = await readFile(fileURLToPath(import.meta.url), 'utf8');

// Absolute paths, backslashes and parent-directory traversal are unsafe to extract into vendor output.
export function isUnsafeArchivePath(name) {
  return name.startsWith('/') || name.includes('\\') || name.split('/').includes('..');
}

// Pure (takes source texts), so tests can exercise it: sha256 of the preparer source + each injected file.
export function rowFingerprint(source, injected = []) {
  const hash = createHash('sha256').update(source);
  for (const text of injected) hash.update('\0').update(text);
  return hash.digest('hex');
}

// Row shape: id, title, notice (WEBPC.txt body), optional tweak (payloadDir) => {}, optional
// inject { name, src } or a list of them (written into the payload after the tweak), optional keep
// (archive paths: extract only these, and fail if one is missing; needed for big releases). Version, URL, SHA-256, upstream and the licence pin come from
// catalog.yaml and are merged in by staticPlan (imported by other preparers for
// rowFingerprint, so nothing here may run at import time).
export const staticApps = [
  {
    id: 'sqliteviz',
    title: 'SQLiteViz',
    notice: 'Official Vite build, unmodified. All asset URLs are relative, so it serves from the /pc/vendor/sqliteviz/ sub-path. The bundled service worker is scoped to /pc/vendor/sqliteviz/ and only precaches its own assets. Map charts can fetch tiles and fonts from public map tile servers when the user creates a map (user-initiated, like CyberChef URL-fetch operations). See docs/webpc/static-apps.md.',
  },
  {
    id: 'beepbox',
    title: 'BeepBox',
    notice: 'Official release bundle (MIT; the release ZIP ships no licence file, so the repo LICENSE.md at the pinned tag is pinned by SHA-256 and copied here). WebPC removes the Google Fonts stylesheet (the UI falls back to system sans-serif), removes the service-worker registration (upstream requests scope "/" and would precache a third-party CDN, shadowing the whole site if it could install), prunes the files nothing loads (unminified editor, minified synth, beepbox_offline.html, index_debug.html, source maps, macOS .DS_Store — the About link to beepbox_offline.html 404s by design), keeps player/ (the "View in Song Player" menu item and copied HTML embeds point at it at runtime) with its Google Fonts link stripped, and injects webpc-audio-guard.js before the app scripts so the WebPC wrapper can pause and suspend audio when its window closes. The song stays in the URL hash; the WebPC wrapper mirrors it to localStorage. Share-menu shortener links (tinyurl, is.gd, …) and the PayPal donation form only send data when the user explicitly submits them. See docs/webpc/static-apps.md.',
    inject: { name: 'webpc-audio-guard.js', src: 'scripts/pc/static-apps/audio-guard.js' },
    tweak: tweakBeepBox,
  },
  {
    id: 'emulatorjs',
    title: 'EmulatorJS',
    notice: 'Official release archive (GPL-3.0), of which WebPC ships only the loader, the minified frontend, the archive helpers (game .zip, .7z and .rar files) and the Nintendo 64 (mupen64plus_next), Super Nintendo (snes9x) and PlayStation (pcsx_rearmed) cores, each core in both builds EmulatorJS picks between (WebGL 2 and the legacy WebGL 1 build, which snes9x uses by default), so it never falls back to the EmulatorJS CDN for a core. The threaded cores are left out: EmulatorJS only asks for them when EJS_threads is set, which WebPC never does. Each core\'s licence is in cores/ (snes9x is licensed for non-commercial use only). WebPC replaces the upstream demo page with its own picker page (webpc-player.js), which starts EmulatorJS on a game file the user opens; the file stays in the browser, as a blob: URL. It sets an English UI without translation downloads, and injects webpc-audio-guard.js so the WebPC wrapper can suspend audio when its window closes. EmulatorJS checks its CDN for a newer version only on localhost; netplay is off unless the page sets two debug flags, which WebPC does not. WebPC ships no games and no BIOS files. See docs/webpc/static-apps.md.',
    keep: emulatorjsFiles(),
    inject: [
      { name: 'webpc-audio-guard.js', src: 'scripts/pc/static-apps/audio-guard.js' },
      { name: 'index.html', src: 'scripts/pc/emulatorjs/index.html' },
      { name: 'webpc-player.js', src: 'scripts/pc/emulatorjs/player.js' },
      { name: 'webpc-systems.js', src: 'scripts/pc/emulatorjs/systems.js' },
    ],
    tweak: emulatorjsCoreLicences,
  },
];

// The EmulatorJS release files WebPC ships (archive paths): see the emulatorjs row's notice.
export function emulatorjsFiles(systems = EMULATORJS_SYSTEMS) {
  const cores = Object.values(systems).map(s => s.core);
  return [
    'LICENSE', 'docs/Logo.png',
    'data/loader.js', 'data/emulator.min.js', 'data/emulator.min.css', 'data/version.json',
    ...['extract7z.js', 'extractzip.js', 'libunrar.js', 'libunrar.wasm'].map(f => `data/compression/${f}`),
    ...cores.flatMap(core => [`data/cores/${core}-wasm.data`, `data/cores/${core}-legacy-wasm.data`, `data/cores/reports/${core}.json`]),
  ];
}

// Each core package (.data, a 7z archive) carries its licence; copy it out where notices() finds it.
async function emulatorjsCoreLicences(payload) {
  for (const { core } of Object.values(EMULATORJS_SYSTEMS)) {
    const out = join(payload, 'cores');
    const tmp = join(payload, `.licence-${core}`);
    await mkdir(tmp, { recursive: true });
    extractArchive(join(payload, `data/cores/${core}-wasm.data`), tmp, ['license.txt']);
    await mkdir(out, { recursive: true });
    await copyFile(join(tmp, 'license.txt'), join(out, `${core}.LICENSE.txt`)).catch(() => { throw new Error(`emulatorjs: ${core} core has no license.txt; upstream changed, refusing to prepare.`); });
    await rm(tmp, { recursive: true, force: true });
  }
}

// Pure (unit-tested): every enabled row merged with its catalog pin. Rows whose release ZIP
// ships no licence file get the repo licence fetched from the raw tag path, pinned by SHA-256.
export function staticPlan(catalog) {
  return staticApps.filter(row => isEnabled(catalog, row.id)).map(row => {
    const source = appSources(catalog, row.id, 'github-release')[0];
    if (!source) throw new Error(`${row.id}: catalog.yaml has no github-release source`);
    const license = source.license ? { name: source.license.path, sha256: source.license.sha256, url: `https://raw.githubusercontent.com/${source.repo}/${source.tag}/${source.license.path}` } : null;
    return { ...row, version: String(source.tag).replace(/^v/, ''), url: source.url, sha256: source.sha256, upstream: `https://github.com/${source.repo}`, license };
  });
}

// BeepBox tweaks. Each find/replace fails loudly: a missing string means upstream changed.
async function tweakBeepBox(payload) {
  const html = join(payload, 'index.html');
  let text = await readFile(html, 'utf8');
  const font = '<link href="https://fonts.googleapis.com/css?family=Roboto" rel="stylesheet" rel="stylesheet" media="none" onload="if (this.media != \'all\') this.media=\'all\';" />';
  if (!text.includes(font)) throw new Error('beepbox: Google Fonts link not found; upstream changed, refusing to prepare.');
  if (text.split('<head>').length !== 2) throw new Error('beepbox: index.html must contain <head> exactly once; upstream changed, refusing to prepare.');
  text = text.replace(font, '').replace('<head>', '<head>\n\t<script src="./webpc-audio-guard.js"></script>');
  await writeFile(html, text);
  const js = join(payload, 'beepbox_editor.min.js');
  const code = await readFile(js, 'utf8');
  const sw = '"serviceWorker"in navigator&&navigator.serviceWorker.register("/service_worker.js",{updateViaCache:"all",scope:"/"}).catch((()=>{}))';
  if (!code.includes(sw)) throw new Error('beepbox: service-worker registration not found; upstream changed, refusing to prepare.');
  const tweaked = code.replace(sw, 'false');
  new Script(tweaked); // syntax-check the tweaked bundle before it can be served
  await writeFile(js, tweaked);
  // Prune the files nothing loads: they would stay publicly reachable even though no page
  // fetches them (unminified editor, minified synth, offline/debug pages, source maps, macOS
  // junk). The minified synth is unreferenced (editor and player bundles inline the synth; the
  // About example page uses the UNminified one), so it goes, but beepbox_synth.js and
  // synth_example.html stay: index.html's About section links to the example page.
  for (const junk of ['beepbox_editor.js', 'beepbox_synth.min.js', 'beepbox_offline.html', 'index_debug.html', 'service_worker.js', '.DS_Store']) await rm(join(payload, junk), { force: true });
  const pruneMaps = async dir => { for (const entry of await readdir(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) await pruneMaps(path); else if (entry.name.endsWith('.map')) await rm(path, { force: true }); } };
  await pruneMaps(payload);
  // player/ stays: the bundle builds "View in Song Player" and copied HTML embeds at runtime,
  // pointing at player/#song=... Strip its Google Fonts link, fail loudly.
  const playerHtml = join(payload, 'player', 'index.html');
  const playerText = await readFile(playerHtml, 'utf8');
  if (!playerText.includes(font)) throw new Error('beepbox: player Google Fonts link not found; upstream changed, refusing to prepare.');
  await writeFile(playerHtml, playerText.replace(font, ''));
}

// .zip releases go through unzip; .7z through 7z (Linux CI: p7zip-full) or bsdtar (macOS), whichever is installed.
const sevenZipTool = (() => {
  let tool;
  return () => tool ??= ['7z', 'bsdtar'].find(name => { try { execFileSync(name, name === '7z' ? ['i'] : ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })
    ?? (() => { throw new Error('a .7z release needs 7z or bsdtar on PATH'); })();
})();

export function listArchive(file) {
  if (file.endsWith('.zip')) return execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n');
  if (sevenZipTool() === 'bsdtar') return execFileSync('bsdtar', ['-tf', file], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim().split('\n');
  // -slt prints a "Path = name" line per entry; with -ba it skips the archive's own header block.
  return execFileSync('7z', ['l', '-ba', '-slt', file], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(line => line.startsWith('Path = ')).map(line => line.slice(7).trim());
}

// Extract the named entries (all when names is empty) into dest.
export function extractArchive(file, dest, names = []) {
  if (file.endsWith('.zip')) return execFileSync('unzip', ['-q', file, ...names, '-d', dest]);
  if (sevenZipTool() === 'bsdtar') return execFileSync('bsdtar', ['-xf', file, '-C', dest, ...names]);
  return execFileSync('7z', ['x', '-y', '-bso0', '-bsp0', `-o${dest}`, file, ...names]);
}

async function notices(dir, target, relative = '') {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name), rel = join(relative, entry.name);
    if (entry.isDirectory()) await notices(path, target, rel);
    else if (/^(LICENSE|NOTICE)|\.LICEN[CS]E(?:\.txt)?$/i.test(entry.name)) {
      await mkdir(join(target, relative), { recursive: true });
      await copyFile(path, join(target, rel));
    }
  }
}

async function prepare(app) {
  const injects = [].concat(app.inject ?? []);
  const injected = await Promise.all(injects.map(file => readFile(join(root, file.src), 'utf8')));
  const fingerprint = rowFingerprint(preparerSource, injected);
  const output = join(root, 'public/pc/vendor', app.id);
  const marker = join(output, '.release.json');
  try {
    const installed = JSON.parse(await readFile(marker, 'utf8'));
    await access(join(output, 'index.html'));
    if (installed.sha256 === app.sha256 && installed.fingerprint === fingerprint) { console.log(`${app.title} ${app.version} already prepared.`); return; }
  } catch { /* First build or incomplete cache: verify and extract below. */ }
  await mkdir(cache, { recursive: true });
  const zip = join(cache, `${app.id}-${app.version}${app.url.endsWith('.7z') ? '.7z' : '.zip'}`);
  let bytes;
  try { bytes = await readFile(zip); } catch {
    console.log(`Downloading ${app.title} ${app.version}…`);
    const response = await fetch(app.url, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`${app.id}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== app.sha256) throw new Error(`${app.id}: checksum mismatch; no assets replaced.`);
  await writeFile(zip, bytes);
  const names = listArchive(zip);
  if (names.some(isUnsafeArchivePath)) throw new Error(`${app.id}: unsafe archive path`);
  const missing = (app.keep ?? []).filter(name => !names.includes(name));
  if (missing.length) throw new Error(`${app.id}: not in the release archive: ${missing.join(', ')}; upstream changed, refusing to prepare.`);
  await mkdir(join(root, 'public/pc/vendor'), { recursive: true });
  const stage = `${output}.staging-${process.pid}`;
  await mkdir(stage, { recursive: true });
  try {
    extractArchive(zip, stage, app.keep ?? []);
    // Payload is the single top-level directory when the zip wraps one (__MACOSX junk aside), otherwise the zip root.
    const entries = (await readdir(stage, { withFileTypes: true })).filter(entry => entry.name !== '__MACOSX');
    const payload = entries.length === 1 && entries[0].isDirectory() ? join(stage, entries[0].name) : stage;
    if (app.tweak) await app.tweak(payload);
    for (const [i, file] of injects.entries()) await writeFile(join(payload, file.name), injected[i]);
    try { await access(join(payload, 'index.html')); } catch { throw new Error(`${app.id}: index.html not found in the release payload`); }
    const thirdParty = join(root, 'public/third-party', app.id);
    await mkdir(thirdParty, { recursive: true });
    await notices(payload, thirdParty);
    if (app.license) {
      const response = await fetch(app.license.url, { signal: AbortSignal.timeout(60000) });
      const license = Buffer.from(await response.arrayBuffer());
      if (createHash('sha256').update(license).digest('hex') !== app.license.sha256) throw new Error(`${app.id}: licence checksum mismatch; not copied.`);
      await writeFile(join(thirdParty, app.license.name), license);
    }
    await writeFile(join(thirdParty, 'WEBPC.txt'), `${app.title} ${app.version}\nUpstream: ${app.upstream}\nRelease: ${app.url}\nSHA-256: ${app.sha256}\n${app.notice}\n`);
    await writeFile(join(payload, '.release.json'), JSON.stringify({ version: app.version, sha256: app.sha256, url: app.url, fingerprint }));
    await rm(output, { recursive: true, force: true });
    await rename(payload, output);
  } finally { await rm(stage, { recursive: true, force: true }); }
  console.log(`Prepared ${app.title} ${app.version}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const catalog = loadCatalog();
  const planned = new Map(staticPlan(catalog).map(app => [app.id, app]));
  for (const row of staticApps) {
    const app = planned.get(row.id);
    if (!app) { console.log(`Skipped ${row.id}: disabled in catalog.yaml.`); continue; }
    await prepare(app);
  }
}
