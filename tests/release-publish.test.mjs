// Runs scripts/release/publish-dist.sh for real in a scratch git repo, with a fake `gh` that logs
// its calls and answers like GitHub. Guards the 2026-12-09 bug: the script picked the draft by tag,
// and a stale draft sharing the published v0.1.0 tag made it retag and overwrite that release.
// Run: node --test tests/release-publish.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// The fake gh: logs every call; answers the published-tag lookup from PUBLISHED, the draft lookup
// with DRAFT_ID, and a release create with id 99.
const FAKE_GH = `#!/usr/bin/env bash
echo "$*" >> "$GH_LOG"
case "$1 $2" in
  "api repos/o/r/releases/tags/"*) t="\${2##*/}"; case " $PUBLISHED " in *" $t "*) exit 0;; *) exit 1;; esac;;
  "api repos/o/r/releases") echo "$DRAFT_ID";;
esac
exit 0
`;
const FAKE_SHA256SUM = `#!/usr/bin/env bash
echo "0000000000000000000000000000000000000000000000000000000000000000  $1"
`;

// A scratch repo with the release scripts, a dist/ to pack, a published tag v0.2.0 and one feat
// commit after it, so the next version is v0.3.0.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'webpc-publish-'));
  mkdirSync(join(dir, 'scripts/release'), { recursive: true });
  for (const f of ['publish-dist.sh', 'versions.mjs']) copyFileSync(join(root, 'scripts/release', f), join(dir, 'scripts/release', f));
  mkdirSync(join(dir, 'dist/pc'), { recursive: true });
  mkdirSync(join(dir, 'dist/third-party'), { recursive: true });
  writeFileSync(join(dir, 'dist/pc/index.html'), 'pc');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  writeFileSync(join(bin, 'sha256sum'), FAKE_SHA256SUM);
  chmodSync(join(bin, 'gh'), 0o755);
  chmodSync(join(bin, 'sha256sum'), 0o755);
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'feat: first');
  git('tag', 'v0.1.0');
  git('commit', '-q', '--allow-empty', '-m', 'fix: second');
  git('tag', 'v0.2.0');
  git('commit', '-q', '--allow-empty', '-m', 'feat: an emulator');
  return { dir, bin };
}

function publish({ draftId = '', published = 'v0.1.0 v0.2.0' }) {
  const { dir, bin } = scratch();
  const log = join(dir, 'gh.log');
  writeFileSync(log, '');
  try {
    const run = spawnSync('bash', [join(dir, 'scripts/release/publish-dist.sh')], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GH_LOG: log, DRAFT_ID: draftId, PUBLISHED: published },
    });
    return { status: run.status, stderr: run.stderr, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a stale draft sharing a published tag is moved by its id; the published release is never edited', () => {
  // Today's state: draft 463 still carries tag v0.1.0, which the published v0.1.0 also has.
  const { status, stderr, calls } = publish({ draftId: '463' });
  assert.equal(status, 0, stderr);
  assert.ok(calls.some(c => /^api -X PATCH repos\/o\/r\/releases\/463 -f tag_name=v0\.3\.0 -f name=v0\.3\.0 -f target_commitish=[0-9a-f]{40}$/.test(c)), `the draft moves by id: ${calls.join(' | ')}`);
  assert.ok(!calls.some(c => /^release edit v0\.1\.0\b/.test(c)), 'never edits a release by the shared tag');
  assert.ok(!calls.some(c => /^release (upload|edit) v0\.[12]\.0\b/.test(c)), 'never uploads to or edits a published version');
  assert.ok(calls.some(c => c.startsWith('release upload v0.3.0 ')), 'uploads to the draft, now tagged v0.3.0');
});

test('with no draft, a new draft is created for the next version', () => {
  const { status, stderr, calls } = publish({ draftId: '' });
  assert.equal(status, 0, stderr);
  assert.ok(calls.some(c => c.startsWith('release create v0.3.0 ') && c.includes('--draft')), `creates draft v0.3.0: ${calls.join(' | ')}`);
  assert.ok(!calls.some(c => c.startsWith('api -X PATCH')), 'nothing to move');
});

test('a version that is already a published release is refused, and nothing is moved or uploaded to it', () => {
  const { status, stderr, calls } = publish({ draftId: '463', published: 'v0.1.0 v0.2.0 v0.3.0' });
  assert.notEqual(status, 0, 'the run fails loudly');
  assert.match(stderr, /v0\.3\.0 is already a published release; refusing to change it/);
  assert.ok(!calls.some(c => c.startsWith('api -X PATCH') || c.startsWith('release upload v0.3.0') || c.startsWith('release edit v0.3.0')), `published v0.3.0 untouched: ${calls.join(' | ')}`);
});
