import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { staticApps, staticPlan, isUnsafeArchivePath, rowFingerprint, emulatorjsFiles, listArchive, extractArchive } from '../scripts/pc/prepare-static-apps.mjs';
import { SYSTEMS, pickSystem, ACCEPT } from '../scripts/pc/emulatorjs/systems.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appSources } from '../scripts/catalog/catalog.mjs';

const base = () => parse(readFileSync(new URL('../catalog.yaml', import.meta.url), 'utf8'));

test('every static-apps row keeps its behaviour; the pins come from the catalog', () => {
  assert.ok(staticApps.length > 0, 'table must not be empty');
  const ids = new Set();
  for (const app of staticApps) {
    assert.match(app.id, /^[a-z0-9][a-z0-9-]*$/, `${app.id} must be a safe vendor directory name`);
    assert.ok(!ids.has(app.id), `${app.id} appears twice`);
    ids.add(app.id);
    assert.ok(typeof app.title === 'string' && app.title.length > 0, `${app.id} missing title`);
    assert.ok(typeof app.notice === 'string' && app.notice.length > 0, `${app.id} missing WEBPC.txt notice`);
    assert.ok(app.tweak == null || typeof app.tweak === 'function', `${app.id} tweak must be absent, null or a function`);
    for (const file of [].concat(app.inject ?? [])) assert.ok(typeof file.name === 'string' && typeof file.src === 'string', `${app.id} inject must be absent, {name, src} or a list of them`);
    assert.ok(app.keep == null || (Array.isArray(app.keep) && app.keep.length > 0 && !app.keep.some(isUnsafeArchivePath)), `${app.id} keep must be absent or a list of safe archive paths`);
    assert.ok('version' in app === false && 'url' in app === false && 'sha256' in app === false, `${app.id} must not hard-code pins here; catalog.yaml does`);
  }
});

test('staticPlan merges each enabled row with its catalog pin (version = tag without a leading v)', () => {
  const catalog = base();
  const plan = staticPlan(catalog);
  assert.equal(plan.length, staticApps.length, 'one plan entry per row');
  for (const app of plan) {
    const source = appSources(catalog, app.id, 'github-release')[0];
    assert.equal(app.version, String(source.tag).replace(/^v/, ''), `${app.id} version from the catalog tag`);
    assert.equal(app.url, source.url, `${app.id} url from the catalog`);
    assert.equal(app.sha256, source.sha256, `${app.id} sha256 from the catalog`);
    assert.equal(app.upstream, `https://github.com/${source.repo}`, `${app.id} upstream derived from the catalog repo`);
  }
});

test('a row whose ZIP ships no licence file pins the repo licence from the catalog (path, sha256, raw tag URL)', () => {
  const plan = staticPlan(base()).find(app => app.id === 'beepbox');
  const source = appSources(base(), 'beepbox', 'github-release')[0];
  assert.equal(plan.license.sha256, source.license.sha256, 'licence digest from the catalog');
  assert.equal(plan.license.name, source.license.path, 'saved under the catalog licence path');
  assert.equal(plan.license.url, `https://raw.githubusercontent.com/${source.repo}/${source.tag}/${source.license.path}`, 'fetched from the raw tag path');
});

test('a disabled static app leaves the plan', () => {
  const catalog = base();
  const rowId = staticApps[0].id;
  catalog.apps.find(a => a.id === rowId).enabled = false;
  const plan = staticPlan(catalog);
  assert.ok(!plan.some(app => app.id === rowId), `the disabled app (${rowId}) is not planned`);
  assert.equal(plan.length, staticApps.length - 1, 'the other rows are still planned');
});

test('unsafe archive paths are rejected, safe paths accepted', () => {
  for (const name of ['../x', '/abs', 'a\\b', 'a/../../b', 'a/../../../etc']) {
    assert.ok(isUnsafeArchivePath(name), `must reject: ${JSON.stringify(name)}`);
  }
  for (const name of ['index.html', 'assets/app.js', 'LICENSE', 'nested/dir/file.png']) {
    assert.ok(!isUnsafeArchivePath(name), `must accept: ${JSON.stringify(name)}`);
  }
});

test('rowFingerprint is deterministic and changes with preparer source or injected files', () => {
  const a = rowFingerprint('preparer source v1');
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(rowFingerprint('preparer source v1'), a, 'must be deterministic');
  assert.notEqual(rowFingerprint('preparer source v2'), a, 'a preparer change must force re-preparation');
  const withFile = rowFingerprint('preparer source v1', ['audio guard v1']);
  assert.notEqual(withFile, a, 'an injected file must be part of the fingerprint');
  assert.equal(rowFingerprint('preparer source v1', ['audio guard v1']), withFile, 'must be deterministic');
  assert.notEqual(rowFingerprint('preparer source v1', ['audio guard v2']), withFile, 'an injected-file change must force re-preparation');
});

test('EmulatorJS ships both builds and the report of exactly the cores the player offers', () => {
  const files = emulatorjsFiles();
  const cores = Object.values(SYSTEMS).map(s => s.core);
  assert.deepEqual(cores.sort(), ['mupen64plus_next', 'pcsx_rearmed', 'snes9x'], 'N64, PlayStation and SNES cores');
  for (const core of cores) {
    for (const file of [`data/cores/${core}-wasm.data`, `data/cores/${core}-legacy-wasm.data`, `data/cores/reports/${core}.json`]) assert.ok(files.includes(file), `${file} must ship, or EmulatorJS fetches it from its CDN`);
  }
  assert.ok(!files.some(f => f.includes('-thread-')), 'threaded cores are left out (WebPC never sets EJS_threads)');
  for (const file of ['data/loader.js', 'data/emulator.min.js', 'data/emulator.min.css', 'data/compression/extract7z.js', 'LICENSE', 'docs/Logo.png']) assert.ok(files.includes(file), `${file} must ship`);
  const row = staticApps.find(app => app.id === 'emulatorjs');
  assert.deepEqual(row.keep, files, 'the row extracts exactly that list');
  assert.deepEqual([].concat(row.inject).map(f => f.name).sort(), ['index.html', 'webpc-audio-guard.js', 'webpc-player.js', 'webpc-systems.js'], 'WebPC page, player, console table and audio guard are injected');
});

test('pickSystem: the extension picks the console, case-insensitively; a chosen console wins', () => {
  assert.deepEqual(pickSystem('Mario Kart 64.z64'), { system: 'n64' });
  assert.deepEqual(pickSystem('game.V64'), { system: 'n64' });
  assert.deepEqual(pickSystem('Chrono.SFC'), { system: 'snes' });
  assert.deepEqual(pickSystem('disc.bin'), { system: 'psx' });
  assert.deepEqual(pickSystem('disc.chd'), { system: 'psx' });
  assert.deepEqual(pickSystem('pack.zip', 'snes'), { system: 'snes' }, 'a chosen console wins');
  assert.deepEqual(pickSystem('Chrono.sfc', 'n64'), { system: 'n64' }, 'the choice wins over the extension too');
});

test('pickSystem: archives without a choice, unknown types and unknown choices get a sentence to show', () => {
  assert.match(pickSystem('pack.zip').error, /\.zip file can hold a game for any console\. Choose the console/);
  assert.match(pickSystem('pack.7z').error, /Choose the console/);
  assert.match(pickSystem('notes.txt').error, /^\.txt files are not a supported game/);
  assert.match(pickSystem('README').error, /^This file is not a supported game/);
  assert.match(pickSystem('a.z64', 'gamecube').error, /Unknown console "gamecube"/);
});

test('the file picker offers every console extension and the archives', () => {
  const offered = ACCEPT.split(',');
  for (const { extensions } of Object.values(SYSTEMS)) for (const ext of extensions) assert.ok(offered.includes(`.${ext}`), `.${ext} offered`);
  for (const ext of ['.zip', '.7z', '.rar']) assert.ok(offered.includes(ext), `${ext} offered`);
});

// Runs whichever .7z tool this machine has (7z on Linux CI, bsdtar on macOS), as the preparer does.
test('a .7z release lists its entries and extracts only the named ones', t => {
  const has = tool => { try { execFileSync(tool, tool === '7z' ? ['i'] : ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } };
  const tool = ['7z', 'bsdtar'].find(has);
  if (!tool) return t.skip('neither 7z nor bsdtar is installed');
  const dir = mkdtempSync(join(tmpdir(), 'webpc-7z-'));
  try {
    const src = join(dir, 'src');
    execFileSync('mkdir', ['-p', join(src, 'data/cores')]);
    writeFileSync(join(src, 'LICENSE'), 'licence');
    writeFileSync(join(src, 'data/cores/a-wasm.data'), 'core a');
    writeFileSync(join(src, 'data/cores/b-wasm.data'), 'core b');
    const archive = join(dir, 'release.7z');
    if (tool === '7z') execFileSync('7z', ['a', '-bso0', '-bsp0', archive, 'LICENSE', 'data'], { cwd: src });
    else execFileSync('bsdtar', ['--format', '7zip', '-cf', archive, 'LICENSE', 'data'], { cwd: src });
    const names = listArchive(archive);
    for (const name of ['LICENSE', 'data/cores/a-wasm.data', 'data/cores/b-wasm.data']) assert.ok(names.includes(name), `lists ${name} (got ${names.join(', ')})`);
    assert.ok(!names.some(isUnsafeArchivePath), 'no unsafe names');
    const out = join(dir, 'out');
    execFileSync('mkdir', ['-p', out]);
    extractArchive(archive, out, ['LICENSE', 'data/cores/a-wasm.data']);
    assert.ok(existsSync(join(out, 'LICENSE')) && existsSync(join(out, 'data/cores/a-wasm.data')), 'the named entries are extracted');
    assert.ok(!existsSync(join(out, 'data/cores/b-wasm.data')), 'an entry not named stays in the archive');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the EmulatorJS picker shows only once its script listens for the file', () => {
  const html = readFileSync(new URL('../scripts/pc/emulatorjs/index.html', import.meta.url), 'utf8');
  const player = readFileSync(new URL('../scripts/pc/emulatorjs/player.js', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<body[^>]*data-state/, 'the page starts with no state, so the wrapper waits');
  assert.match(html, /body:not\(\[data-state="picking"\]\) #webpc-picker \{ display: none; \}/, 'the picker is hidden until the state is picking');
  const listens = player.indexOf("input.addEventListener('change'");
  const ready = player.lastIndexOf("document.body.dataset.state = 'picking'"); // the error path resets to picking earlier in the file
  assert.ok(listens > 0 && ready > listens, 'picking is set after the change listener is attached');
});
