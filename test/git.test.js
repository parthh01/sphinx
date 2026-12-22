import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { commitSnapshot, manualSnapshot, matches, pushDestination, pushSnapshots, repository, revalidateSnapshot } from '../src/git.js';

const exec = promisify(execFile);
const home = await mkdtemp(join(tmpdir(), 'sphinx-git-home-'));
const previousHome = process.env.SPHINX_HOME;
process.env.SPHINX_HOME = home;
after(async () => {
  if (previousHome === undefined) delete process.env.SPHINX_HOME;
  else process.env.SPHINX_HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});

const defaults = {
  version: 1, enabled: true, provider: 'auto', model: null, level: 'standard', mode: 'block',
  events: ['pre-push', 'pre-commit'], branches: ['main', 'master'], remotes: ['*'], exclude: [],
  maxContextBytes: 120000, timeoutSeconds: 180, receiptHours: 24,
};
const zero = '0'.repeat(40);

async function command(cwd, ...args) {
  const { stdout } = await exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  return stdout.trim();
}

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'sphinx-git-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await command(cwd, 'init', '-b', 'main');
  await command(cwd, 'config', 'user.name', 'Sphinx test');
  await command(cwd, 'config', 'user.email', 'sphinx@example.invalid');
  return cwd;
}

async function commit(cwd, files, message = 'test change') {
  for (const [name, body] of Object.entries(files)) {
    const filename = join(cwd, name);
    await mkdir(join(filename, '..'), { recursive: true });
    await writeFile(filename, body);
  }
  await command(cwd, 'add', '--all');
  await command(cwd, 'commit', '-m', message);
  return command(cwd, 'rev-parse', 'HEAD');
}

function push(cwd, head, base = zero, config = defaults, extra = {}) {
  return pushSnapshots({
    cwd, remote: 'origin', remoteUrl: 'https://example.invalid/sphinx.git',
    input: `refs/heads/main ${head} refs/heads/main ${base}\n`, config, ...extra,
  });
}

test('initial push captures committed metadata without eagerly loading source content', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'worker.js': 'export const operation = "committed";\n' });
  await writeFile(join(cwd, 'worker.js'), 'UNCOMMITTED_SECRET\n');
  const [snapshot] = await push(cwd, head);
  assert.equal(snapshot.base, null);
  assert.equal(snapshot.head, head);
  assert.equal(snapshot.sourceRef, 'refs/heads/main');
  assert.deepEqual(snapshot.files, ['worker.js']);
  assert.deepEqual(snapshot.stats, { additions: 1, deletions: 0, files: 1 });
  assert.equal(snapshot.version, 2);
  assert.deepEqual(JSON.parse(snapshot.evidence).changedPaths, ['worker.js']);
  assert.doesNotMatch(snapshot.evidence, /export const operation/);
  assert.doesNotMatch(snapshot.evidence, /UNCOMMITTED_SECRET/);
  assert.equal(snapshot.repoRoot, (await repository(cwd)).root);
});

test('destination ref, rather than local branch, decides push coverage', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'a.txt': 'content\n' });
  const snapshots = await push(cwd, head, zero, defaults, {
    input: `refs/heads/feature ${head} refs/heads/main ${zero}\nrefs/heads/main ${head} refs/heads/preview ${zero}\n`,
  });
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].target.ref, 'refs/heads/main');
  assert.equal(snapshots[0].sourceRef, 'refs/heads/feature');
});

test('a push of HEAD records the branch HEAD names, or HEAD when detached, with the same identity', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'a.txt': 'content\n' });
  const input = `HEAD ${head} refs/heads/main ${zero}\n`;
  const [attached] = await push(cwd, head, zero, defaults, { input });
  assert.equal(attached.sourceRef, 'refs/heads/main');
  await command(cwd, 'checkout', '-q', '--detach');
  const [detached] = await push(cwd, head, zero, defaults, { input });
  assert.equal(detached.sourceRef, 'HEAD');
  assert.equal(detached.id, attached.id);
});

test('handles multiple refs while skipping deletions, unchanged refs, and tags', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'a.txt': 'content\n' });
  const input = [
    `refs/heads/main ${head} refs/heads/main ${zero}`,
    `refs/heads/main ${head} refs/heads/master ${zero}`,
    `(delete) ${zero} refs/heads/old ${head}`,
    `refs/heads/main ${head} refs/heads/main ${head}`,
    `refs/tags/v1 ${head} refs/tags/v1 ${zero}`,
  ].join('\n');
  assert.equal((await push(cwd, head, zero, defaults, { input })).length, 2);
  assert.deepEqual(await push(cwd, head, zero, { ...defaults, remotes: ['upstream'] }), []);
  assert.deepEqual(await push(cwd, head, zero, { ...defaults, enabled: false }), []);
});

test('force pushes compare destination tree directly, not a merge base', async t => {
  const cwd = await fixture(t);
  const base = await commit(cwd, { 'state.txt': 'original\n' });
  const destination = await commit(cwd, { 'state.txt': 'destination-only\n' });
  await command(cwd, 'checkout', '-b', 'replacement', base);
  const head = await commit(cwd, { 'state.txt': 'replacement\n' });
  const [snapshot] = await push(cwd, head, destination);
  assert.equal(snapshot.base, destination);
  assert.equal(snapshot.head, head);
  assert.deepEqual(snapshot.stats, { additions: 1, deletions: 1, files: 1 });
});

test('missing destination history fails with fetch instructions without fetching', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'a.txt': 'content\n' });
  await assert.rejects(push(cwd, head, 'f'.repeat(40)), /Fetch the destination history with git fetch/);
});

test('identity binds destination, policy, and excluded changes', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'code.js': 'export const a = 1;\n', 'generated.txt': 'first\n' });
  const config = { ...defaults, exclude: ['generated.txt'] };
  const [first] = await push(cwd, head, zero, config);
  const [again] = await push(cwd, head, zero, config);
  const [policy] = await push(cwd, head, zero, { ...config, level: 'thorough' });
  const [destination] = await push(cwd, head, zero, config, { remoteUrl: 'ssh://other/repo.git' });
  const next = await commit(cwd, { 'generated.txt': 'second\n' });
  const [excluded] = await push(cwd, next, zero, config);
  assert.equal(first.id, again.id);
  assert.notEqual(first.id, policy.id);
  assert.notEqual(first.id, destination.id);
  assert.notEqual(first.id, excluded.id);
  assert.deepEqual(first.files, ['code.js']);
  assert.deepEqual(first.omitted, ['generated.txt']);
  assert.doesNotMatch(first.evidence, /\+first/);
});

test('staged evidence includes partial staging, excludes subsequent working edits', async t => {
  const cwd = await fixture(t);
  await commit(cwd, { 'code.js': 'export const a = 1;\n' });
  await writeFile(join(cwd, 'code.js'), 'export const a = 2;\n');
  await command(cwd, 'add', 'code.js');
  await writeFile(join(cwd, 'code.js'), 'WORKING_TREE_SECRET\n');
  const snapshot = await commitSnapshot({ cwd, config: defaults });
  assert.equal(snapshot.indexEntries[0].oid, await command(cwd, 'rev-parse', ':code.js'));
  assert.deepEqual(snapshot.indexEntries.map(entry => entry.path), ['code.js']);
  assert.doesNotMatch(snapshot.evidence, /WORKING_TREE_SECRET/);
  assert.match(snapshot.tree, /^index:[a-f0-9]{64}$/);
  assert.deepEqual(snapshot.stats, { additions: 1, deletions: 1, files: 1 });
});

test('supports unborn staged commits and returns null for an empty index diff', async t => {
  const cwd = await fixture(t);
  assert.equal(await commitSnapshot({ cwd, config: defaults }), null);
  await writeFile(join(cwd, 'first.txt'), 'first\n');
  await command(cwd, 'add', 'first.txt');
  const snapshot = await commitSnapshot({ cwd, config: defaults });
  assert.equal(snapshot.head, null);
  assert.equal(snapshot.base, null);
  assert.deepEqual(snapshot.files, ['first.txt']);
  assert.equal(snapshot.indexEntries[0].oid, await command(cwd, 'rev-parse', ':first.txt'));
  await command(cwd, 'commit', '-m', 'first');
  assert.equal(await commitSnapshot({ cwd, config: defaults }), null);
});

test('manual check uses live remote and upstream destination, matching pre-push identity', async t => {
  const cwd = await fixture(t);
  const remote = await mkdtemp(join(tmpdir(), 'sphinx-remote-'));
  t.after(() => rm(remote, { recursive: true, force: true }));
  await command(remote, 'init', '--bare');
  await command(cwd, 'remote', 'add', 'upstream', remote);
  const base = await commit(cwd, { 'a.txt': 'base\n' });
  await command(cwd, 'push', '--set-upstream', 'upstream', 'main');
  const head = await commit(cwd, { 'a.txt': 'new\n' });
  const manual = await manualSnapshot({ cwd, config: defaults });
  const [hook] = await push(cwd, head, base, defaults, { remote: 'upstream', remoteUrl: remote });
  assert.equal(manual.id, hook.id);
  assert.equal(manual.target.remote, 'upstream');
  assert.equal(manual.base, base);
});

test('never runs configured external diff or textconv', async t => {
  const cwd = await fixture(t);
  await commit(cwd, { '.gitattributes': '*.txt diff=dangerous\n', 'a.txt': 'before\n' });
  const head = await commit(cwd, { 'a.txt': 'after\n' });
  await command(cwd, 'config', 'diff.external', 'false');
  await command(cwd, 'config', 'diff.dangerous.textconv', 'false');
  const [snapshot] = await push(cwd, head);
  assert.deepEqual(snapshot.files, ['.gitattributes', 'a.txt']);
  assert.deepEqual(snapshot.stats, { additions: 2, deletions: 0, files: 2 });
});

test('a 417 KiB initial patch needs only bounded metadata during checkpoint capture', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'large.txt': 'large line\n'.repeat(42701) });
  const [snapshot] = await push(cwd, head, zero, { ...defaults, maxContextBytes: 1000 });
  assert.deepEqual(snapshot.stats, { additions: 42701, deletions: 0, files: 1 });
  assert.ok(Buffer.byteLength(snapshot.evidence) <= 1000);
  assert.doesNotMatch(snapshot.evidence, /large line/);
});

test('full-file context and patches are deferred regardless of file size', async t => {
  const cwd = await fixture(t);
  const body = 'unchanged line\n'.repeat(1000);
  const base = await commit(cwd, { 'large.txt': body });
  const head = await commit(cwd, { 'large.txt': `changed line\n${body}` });
  const [snapshot] = await push(cwd, head, base, { ...defaults, maxContextBytes: 4000 });
  assert.deepEqual(snapshot.files, ['large.txt']);
  assert.deepEqual(snapshot.omitted, []);
  assert.deepEqual(snapshot.contextOmitted, []);
  assert.doesNotMatch(snapshot.evidence, /changed line|unchanged line/);
  assert.ok(Buffer.byteLength(snapshot.evidence) <= 4000);
});

test('sensitive paths never enter evidence and cannot be unignored', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, {
    'code.js': 'export const a = 1;\n', '.env': 'TOP_SECRET_TOKEN\n',
    'nested/private.key': 'PRIVATE_KEY_MATERIAL\n', '.sphinxignore': '!.env\n!nested/private.key\n',
  });
  const [snapshot] = await push(cwd, head);
  assert.deepEqual(snapshot.omitted, ['.env', 'nested/private.key']);
  assert.doesNotMatch(snapshot.evidence, /TOP_SECRET_TOKEN|PRIVATE_KEY_MATERIAL/);
  assert.equal(snapshot.stats.files, 2);
});

test('repository ignores filter content before retrieval and policy changes invalidate identity', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'code.js': 'okay\n', 'secret.data': 'NO_PEEK\n' });
  await writeFile(join(cwd, '.sphinxignore'), 'secret.data\n');
  const [first] = await push(cwd, head);
  assert.doesNotMatch(first.evidence, /NO_PEEK/);
  assert.doesNotMatch(first.evidence, /secret\.data/);
  assert.doesNotMatch(first.evidence, /example\.invalid/);
  await writeFile(join(cwd, '.sphinxignore'), 'secret.data\n# updated policy\n');
  const [second] = await push(cwd, head);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first.files, ['code.js']);
});

test('pending snapshot validation rejects source, ignore-policy, and configuration changes', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'code.js': 'first\n' });
  const [snapshot] = await push(cwd, head);
  assert.equal(await revalidateSnapshot(snapshot, defaults), true);
  await writeFile(join(cwd, 'code.js'), 'working edit\n');
  assert.equal(await revalidateSnapshot(snapshot, defaults), true);
  assert.equal(await revalidateSnapshot(snapshot, { ...defaults, level: 'thorough' }), false);
  await writeFile(join(cwd, '.sphinxignore'), '*.tmp\n');
  assert.equal(await revalidateSnapshot(snapshot, defaults), false);
  await rm(join(cwd, '.sphinxignore'));
  await commit(cwd, { 'code.js': 'second\n' });
  assert.equal(await revalidateSnapshot(snapshot, defaults), false);
});

test('staged validation rejects index edits while allowing working-tree edits', async t => {
  const cwd = await fixture(t);
  await commit(cwd, { 'code.js': 'first\n' });
  await writeFile(join(cwd, 'code.js'), 'second\n');
  await command(cwd, 'add', 'code.js');
  const snapshot = await commitSnapshot({ cwd, config: defaults });
  assert.equal(await revalidateSnapshot(snapshot, defaults), true);
  await writeFile(join(cwd, 'code.js'), 'third\n');
  assert.equal(await revalidateSnapshot(snapshot, defaults), true);
  await command(cwd, 'add', 'code.js');
  assert.equal(await revalidateSnapshot(snapshot, defaults), false);
});

test('ignored-only changes need no checkpoint, including binary private keys', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { '.env': 'secret\n', 'private.key': Buffer.from([0, 1, 2, 3]) });
  assert.deepEqual(await push(cwd, head), []);
});

test('binary metadata remains available without loading binary content', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'image.bin': Buffer.from([0, 1, 2]), 'code.js': 'okay\n' });
  const [binary] = await push(cwd, head);
  assert.deepEqual(binary.binaryFiles, ['image.bin']);
  assert.deepEqual(binary.stats, { additions: 1, deletions: 0, files: 2 });
  const [snapshot] = await push(cwd, head, zero, { ...defaults, exclude: ['*.bin'] });
  assert.deepEqual(snapshot.files, ['code.js']);
});

test('literal paths are safe even when their names resemble Git pathspec magic', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { ':(glob)*.txt': 'literal\n', 'other.txt': 'ordinary\n' });
  const [snapshot] = await push(cwd, head, zero, { ...defaults, exclude: ['other.txt'] });
  assert.deepEqual(snapshot.files, [':(glob)*.txt']);
  assert.deepEqual(JSON.parse(snapshot.evidence).changedPaths, [':(glob)*.txt']);
  assert.doesNotMatch(snapshot.evidence, /\+ordinary/);
});

test('NUL-separated path parsing preserves filenames containing tabs and newlines', async t => {
  const cwd = await fixture(t);
  const filename = 'strange\tname\nfile.js';
  const head = await commit(cwd, { [filename]: 'export const okay = true;\n' });
  const [snapshot] = await push(cwd, head);
  assert.deepEqual(snapshot.files, [filename]);
  assert.deepEqual(snapshot.stats, { additions: 1, deletions: 0, files: 1 });
  assert.deepEqual(JSON.parse(snapshot.evidence).changedPaths, [filename]);
});

test('mode-only changes remain visible and assessable', async t => {
  const cwd = await fixture(t);
  const base = await commit(cwd, { 'run.sh': '#!/bin/sh\nexit 0\n' });
  await chmod(join(cwd, 'run.sh'), 0o755);
  await command(cwd, 'add', 'run.sh');
  await command(cwd, 'commit', '-m', 'make executable');
  const head = await command(cwd, 'rev-parse', 'HEAD');
  const [snapshot] = await push(cwd, head, base);
  assert.deepEqual(snapshot.stats, { additions: 0, deletions: 0, files: 1 });
  assert.deepEqual(snapshot.files, ['run.sh']);
});

test('Git content commands receive only allowed paths, never ignored paths', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'code.js': 'okay\n', '.env': 'SECRET_TOKEN\n', 'private.data': 'SENSITIVE_DATA\n' });
  await writeFile(join(cwd, '.sphinxignore'), 'private.data\n');
  const realGit = (await exec('which', ['git'])).stdout.trim();
  const shim = join(cwd, 'shim');
  const log = join(cwd, 'git-calls.jsonl');
  await mkdir(shim);
  await writeFile(join(shim, 'git'), `#!/usr/bin/env node\nconst fs = require('node:fs');\nconst child = require('node:child_process');\nconst args = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');\nconst result = child.spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });\nprocess.exit(result.status ?? 1);\n`, { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${shim}:${previousPath}`;
  try { await push(cwd, head); }
  finally { process.env.PATH = previousPath; }
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(calls.some(args => args.includes('--name-only')));
  assert.ok(!calls.some(args => args.includes('blob')));
  for (const args of calls) {
    if (args.includes('diff') && !args.includes('--name-only')) {
      assert.ok(args.includes('--numstat'), 'snapshot capture may request counts but never patches');
      assert.deepEqual(args.slice(args.indexOf('--') + 1), ['code.js']);
    }
    assert.ok(!args.some(arg => arg.includes('.env') || arg.includes('private.data')));
  }
});

test('project context is attached explicitly and invalidates the exact checkpoint when edited', async t => {
  const cwd = await fixture(t);
  const head = await commit(cwd, { 'code.js': 'okay\n' });
  await writeFile(join(cwd, '.sphinxcontext.md'), 'Project intention and system boundaries.\n');
  const [first] = await push(cwd, head);
  assert.equal(first.projectContext.text, 'Project intention and system boundaries.');
  assert.equal(first.contextHash, first.projectContext.hash);
  assert.equal(await revalidateSnapshot(first, defaults), true);
  await writeFile(join(cwd, '.sphinxcontext.md'), 'A changed intended invariant.\n');
  assert.equal(await revalidateSnapshot(first, defaults), false);
  const [second] = await push(cwd, head);
  assert.notEqual(first.id, second.id);
  await writeFile(join(cwd, '.sphinxignore'), '.sphinxcontext.md\n');
  const [ignored] = await push(cwd, head);
  assert.equal(ignored.projectContext.text, '');
  await writeFile(join(cwd, '.sphinxcontext.md'), 'Ignored edits do not invalidate context.\n');
  assert.equal(await revalidateSnapshot(ignored, defaults), true);
});

test('a new branch stacked on a pushed feature branch is checked from that branch', async t => {
  const cwd = await fixture(t);
  const main = await commit(cwd, { 'base.js': 'export const base = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/main', main);
  await command(cwd, 'checkout', '-b', 'parent');
  const parent = await commit(cwd, { 'parent.js': 'export const parent = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/parent', parent);
  await command(cwd, 'checkout', '-b', 'child');
  const head = await commit(cwd, { 'child.js': 'export const child = 1;\n' });
  const input = `refs/heads/child ${head} refs/heads/child ${zero}\n`;
  const remoteUrl = 'https://example.invalid/sphinx.git';
  const [snapshot] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, input, config: { ...defaults, branches: ['*'] } });
  assert.equal(snapshot.base, parent);
  assert.deepEqual(snapshot.files, ['child.js']);
  // A parent branch the policy does not check was never assessed, so it is not a base.
  const [unchecked] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, input, config: { ...defaults, branches: ['main', 'child'] } });
  assert.equal(unchecked.base, main);
  assert.deepEqual(unchecked.files, ['child.js', 'parent.js']);
});

test('branch and path glob semantics handle nested names', () => {
  assert.equal(matches('release/*', 'release/team/stable'), true);
  assert.equal(matches('*.js', 'src/main.js', { path: true }), false);
  assert.equal(matches('**/*.js', 'main.js', { path: true }), true);
  assert.equal(matches('**/*.js', 'src/main.js', { path: true }), true);
});

test('a new branch is checked from where it left the remote default branch', async t => {
  const cwd = await fixture(t);
  const main = await commit(cwd, { 'base.js': 'export const base = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/main', main);
  await command(cwd, 'checkout', '-b', 'feature');
  const head = await commit(cwd, { 'feature.js': 'export const feature = 1;\n' });
  const input = `refs/heads/feature ${head} refs/heads/feature ${zero}\n`;
  const [snapshot] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl: 'https://example.invalid/sphinx.git', input, config: { ...defaults, branches: ['*'] } });
  assert.equal(snapshot.base, main);
  assert.deepEqual(snapshot.files, ['feature.js']);
  // A branch with nothing beyond the default branch needs no check.
  const same = `refs/heads/copy ${main} refs/heads/copy ${zero}\n`;
  assert.deepEqual(await pushSnapshots({ cwd, remote: 'origin', remoteUrl: 'https://example.invalid/sphinx.git', input: same, config: { ...defaults, branches: ['*'] } }), []);
  // If the default branch is not checked, its code was never assessed: check the whole tree.
  const [release] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl: 'https://example.invalid/sphinx.git', input: `refs/heads/feature ${head} refs/heads/release/v1 ${zero}\n`, config: { ...defaults, branches: ['release/*'] } });
  assert.equal(release.base, null);
  assert.deepEqual(release.files, ['base.js', 'feature.js']);
});

// A pushed feature branch, then main moves on with someone else's work.
async function rebaseFixture(t) {
  const cwd = await fixture(t);
  const start = await commit(cwd, { 'base.js': 'export const base = 1;\n' });
  await command(cwd, 'checkout', '-b', 'feature');
  const pushed = await commit(cwd, { 'feature.js': 'export const feature = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/feature', pushed);
  await command(cwd, 'checkout', 'main');
  const main = await commit(cwd, { 'theirs.js': 'export const theirs = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/main', main);
  await command(cwd, 'checkout', 'feature');
  return { cwd, start, pushed, main };
}
const config = { ...defaults, branches: ['*'] };
const remoteUrl = 'https://example.invalid/sphinx.git';

test('a force push after a rebase checks the branch\'s own commits, not the ones the rebase brought in', async t => {
  const { cwd, pushed, main } = await rebaseFixture(t);
  await command(cwd, 'rebase', '-q', 'main');
  const head = await command(cwd, 'rev-parse', 'HEAD');
  const [snapshot] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${head} refs/heads/feature ${pushed}\n` });
  assert.equal(snapshot.base, main);
  assert.deepEqual(snapshot.files, ['feature.js']);
  // git push origin HEAD names the same branch.
  const [viaHead] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `HEAD ${head} refs/heads/feature ${pushed}\n` });
  assert.equal(viaHead.base, main);
  // The replaced tip is still needed to tell a rebase apart.
  await assert.rejects(pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${head} refs/heads/feature ${'f'.repeat(40)}\n` }), /Fetch the destination history with git fetch/);
});

test('a rebase is still recognised when the branch it went onto moved on and was fetched before the push', async t => {
  const { cwd, pushed, main } = await rebaseFixture(t);
  await command(cwd, 'rebase', '-q', 'main');
  const head = await command(cwd, 'rev-parse', 'HEAD');
  // An IDE's auto-fetch, or a manual git fetch, between the rebase and the push.
  await command(cwd, 'checkout', '-q', 'main');
  const later = await commit(cwd, { 'later.js': 'export const later = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/main', later);
  await command(cwd, 'checkout', '-q', 'feature');
  const [snapshot] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${head} refs/heads/feature ${pushed}\n` });
  assert.equal(snapshot.base, main);
  assert.deepEqual(snapshot.files, ['feature.js']);
});

test('a rebased branch pushed under another name is recognised when that remote branch is its upstream', async t => {
  const { cwd, pushed, main } = await rebaseFixture(t);
  await command(cwd, 'branch', '-m', 'feature', 'local-feature');
  await command(cwd, 'rebase', '-q', 'main');
  const head = await command(cwd, 'rev-parse', 'HEAD');
  const input = `refs/heads/local-feature ${head} refs/heads/feature ${pushed}\n`;
  // Without an upstream, nothing ties local-feature to origin/feature: it may be replacing someone else's branch.
  const [untracked] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input });
  assert.equal(untracked.base, pushed);
  await command(cwd, 'config', 'branch.local-feature.remote', 'origin');
  await command(cwd, 'config', 'branch.local-feature.merge', 'refs/heads/feature');
  const [tracked] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input });
  assert.equal(tracked.base, main);
  assert.deepEqual(tracked.files, ['feature.js']);
  // git push origin HEAD:feature resolves HEAD to the same branch.
  const [viaHead] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `HEAD ${head} refs/heads/feature ${pushed}\n` });
  assert.equal(viaHead.base, main);
});

test('a branch rebased on a detached HEAD and pushed as HEAD:feature is recognised when HEAD came from the replaced tip', async t => {
  const { cwd, pushed, main } = await rebaseFixture(t);
  // A scratch worktree on the pushed tip, as an agent makes to rebase without touching the developer's checkout.
  const scratch = await mkdtemp(join(tmpdir(), 'sphinx-git-scratch-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const wt = join(scratch, 'wt');
  await command(cwd, 'worktree', 'add', '-q', '--detach', wt, 'refs/remotes/origin/feature');
  await command(wt, 'rebase', '-q', 'refs/remotes/origin/main');
  const head = await command(wt, 'rev-parse', 'HEAD');
  const [snapshot] = await pushSnapshots({ cwd: wt, remote: 'origin', remoteUrl, config, input: `HEAD ${head} refs/heads/feature ${pushed}\n` });
  assert.equal(snapshot.base, main);
  assert.deepEqual(snapshot.files, ['feature.js']);
  // The same in the main checkout, detached from the branch with git checkout --detach.
  await command(cwd, 'checkout', '-q', '--detach', 'feature');
  await command(cwd, 'rebase', '-q', 'main');
  const rebased = await command(cwd, 'rev-parse', 'HEAD');
  const [checkout] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `HEAD ${rebased} refs/heads/feature ${pushed}\n` });
  assert.equal(checkout.base, main);
  assert.deepEqual(checkout.files, ['feature.js']);
});

test('a detached HEAD that moved onto other history since the replaced tip is checked against that tip', async t => {
  const { cwd, main } = await rebaseFixture(t);
  // A second pushed commit, so the push adds more than one commit, all on origin/feature: every other rebase condition holds.
  const pushed = await commit(cwd, { 'more.js': 'export const more = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/feature', pushed);
  // HEAD sat on main's tip, then checked out the feature: HEAD:main overwrites main with another branch's work.
  await command(cwd, 'checkout', '-q', '--detach', 'main');
  await command(cwd, 'checkout', '-q', '--detach', pushed);
  const input = `HEAD ${pushed} refs/heads/main ${main}\n`;
  const [checkout] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input });
  assert.equal(checkout.base, main);
  assert.deepEqual(checkout.files, ['feature.js', 'more.js', 'theirs.js']);
  // A reset onto the feature is a jump too.
  await command(cwd, 'checkout', '-q', '--detach', 'main');
  await command(cwd, 'reset', '-q', '--hard', pushed);
  const [reset] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input });
  assert.equal(reset.base, main);
  assert.deepEqual(reset.files, ['feature.js', 'more.js', 'theirs.js']);
  // So is git update-ref HEAD, as agents and scripts do: its reflog entry has an empty subject.
  await command(cwd, 'checkout', '-q', '--detach', 'main');
  await command(cwd, 'update-ref', 'HEAD', pushed);
  const [updateRef] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input });
  assert.equal(updateRef.base, main);
  assert.deepEqual(updateRef.files, ['feature.js', 'more.js', 'theirs.js']);
});

test('a rebase that leaves nothing of the branch\'s own is not a change', async t => {
  const { cwd, pushed } = await rebaseFixture(t);
  // main took the branch's change (a squash merge), then moved on; the rebase drops the branch's commit.
  await command(cwd, 'checkout', '-q', 'main');
  await commit(cwd, { 'feature.js': 'export const feature = 1;\n' }, 'squash feature');
  const tip = await commit(cwd, { 'later.js': 'export const later = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/main', tip);
  await command(cwd, 'checkout', '-q', 'feature');
  await command(cwd, 'rebase', '-q', 'main');
  const head = await command(cwd, 'rev-parse', 'HEAD');
  assert.equal(head, tip);
  assert.deepEqual(await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${head} refs/heads/feature ${pushed}\n` }), []);
});

test('a rewrite of a shared branch is checked against the tip it replaces, even when it looks like a rebase', async t => {
  // main and feature share start; feature has two pushed commits; main has its own pushed commit.
  const setup = async (branches = ['*']) => {
    const cwd = await fixture(t);
    const start = await commit(cwd, { 'base.js': 'export const base = 1;\n' }, 'Start');
    await command(cwd, 'checkout', '-q', '-b', 'feature');
    await commit(cwd, { 'f.js': 'export const f = 1;\n' }, 'Add f');
    const feature = await commit(cwd, { 'g.js': 'export const g = 1;\n' }, 'Add g');
    await command(cwd, 'update-ref', 'refs/remotes/origin/feature', feature);
    await command(cwd, 'checkout', '-q', 'main');
    const main = await commit(cwd, { 'theirs.js': 'export const theirs = 1;\n' }, 'Main\'s own work');
    await command(cwd, 'update-ref', 'refs/remotes/origin/main', main);
    return { cwd, start, feature, main, push: (input, policy = branches) => pushSnapshots({ cwd, remote: 'origin', remoteUrl, config: { ...config, branches: policy }, input }) };
  };
  {
    // git reset --hard origin/feature on main, then a force push: main's own work is gone.
    const { cwd, feature, main, push } = await setup();
    await command(cwd, 'reset', '-q', '--hard', feature);
    const [reset] = await push(`refs/heads/main ${feature} refs/heads/main ${main}\n`);
    assert.equal(reset?.base, main);
    assert.deepEqual(reset.files, ['f.js', 'g.js', 'theirs.js']);
    // A backup of main's tip on another checked branch changes nothing.
    await command(cwd, 'update-ref', 'refs/remotes/origin/backup', main);
    const [backup] = await push(`refs/heads/main ${feature} refs/heads/main ${main}\n`);
    assert.equal(backup?.base, main);
  }
  {
    // A detached rebase of main onto the feature, pushed as HEAD:main, rewrites main too.
    const { cwd, start, feature, main, push } = await setup();
    await command(cwd, 'checkout', '-q', '--detach', main);
    await command(cwd, 'rebase', '-q', '--onto', feature, start);
    const head = await command(cwd, 'rev-parse', 'HEAD');
    const [detached] = await push(`HEAD ${head} refs/heads/main ${main}\n`);
    assert.equal(detached?.base, main);
  }
  {
    // The branch origin/HEAD names is shared too, here trunk; main still is, since origin/HEAD can be stale.
    const { cwd, feature, main, push } = await setup();
    await command(cwd, 'update-ref', 'refs/remotes/origin/trunk', main);
    await command(cwd, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    await command(cwd, 'checkout', '-q', '-b', 'trunk');
    await command(cwd, 'reset', '-q', '--hard', feature);
    const [trunk] = await push(`refs/heads/trunk ${feature} refs/heads/trunk ${main}\n`);
    assert.equal(trunk?.base, main);
    const [stale] = await push(`refs/heads/main ${feature} refs/heads/main ${main}\n`);
    assert.equal(stale?.base, main);
  }
  {
    // A branch the policy names is shared; under the catch-all alone it is a pull request branch.
    const { cwd, feature, main, push } = await setup();
    await command(cwd, 'update-ref', 'refs/remotes/origin/release/1', main);
    await command(cwd, 'checkout', '-q', '-b', 'release/1', main);
    await command(cwd, 'reset', '-q', '--hard', feature);
    const input = `refs/heads/release/1 ${feature} refs/heads/release/1 ${main}\n`;
    const [named] = await push(input, ['main', 'release/*', 'feature']);
    assert.equal(named?.base, main);
    assert.deepEqual(await push(input, ['*']), [], 'release/1 only matches *');
  }
});

test('a rewrite that brings nothing in, a rewind, or replacing another branch is checked against the tip it overwrites', async t => {
  const { cwd, start, pushed, main } = await rebaseFixture(t);
  // An amend: only what changed since the pushed commit.
  const kept = await commit(cwd, { 'kept.js': 'export const kept = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/feature', kept);
  await writeFile(join(cwd, 'kept.js'), 'export const kept = 2;\n');
  await command(cwd, 'commit', '-q', '--all', '--amend', '--no-edit');
  const amended = await command(cwd, 'rev-parse', 'HEAD');
  const [amend] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${amended} refs/heads/feature ${kept}\n` });
  assert.equal(amend.base, kept);
  assert.deepEqual(amend.stats, { additions: 1, deletions: 1, files: 1 });
  // The same amend already pushed to another checked branch is still an amend, not a rebase onto that branch.
  await command(cwd, 'update-ref', 'refs/remotes/origin/review', amended);
  const [shared] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${amended} refs/heads/feature ${kept}\n` });
  assert.equal(shared?.base, kept);
  assert.deepEqual(shared.stats, { additions: 1, deletions: 1, files: 1 });
  await command(cwd, 'update-ref', '-d', 'refs/remotes/origin/review');
  // A rewind: what it drops is the change.
  const [rewind] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${start} refs/heads/feature ${pushed}\n` });
  assert.equal(rewind.base, pushed);
  assert.deepEqual(rewind.files, ['feature.js']);
  // feature:main overwrites main's history, so the commits main loses are part of the change.
  const [overwrite] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${pushed} refs/heads/main ${main}\n` });
  assert.equal(overwrite.base, main);
  assert.deepEqual(overwrite.files, ['feature.js', 'theirs.js']);
  // A fast-forward checks only the new commits.
  const [forward] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl, config, input: `refs/heads/feature ${kept} refs/heads/feature ${pushed}\n` });
  assert.equal(forward.base, pushed);
  assert.deepEqual(forward.files, ['kept.js']);
});

test('a branch that merged other pushed work starts from one of them, and many remote branches stay fast', async t => {
  const cwd = await fixture(t);
  const main = await commit(cwd, { 'base.js': 'export const base = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/main', main);
  await command(cwd, 'checkout', '-b', 'other');
  const other = await commit(cwd, { 'other.js': 'export const other = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/other', other);
  await command(cwd, 'checkout', '-b', 'parent', main);
  const parent = await commit(cwd, { 'parent.js': 'export const parent = 1;\n' });
  await command(cwd, 'update-ref', 'refs/remotes/origin/parent', parent);
  await command(cwd, 'checkout', '-b', 'child');
  await command(cwd, 'merge', '-q', '--no-edit', 'other');
  const head = await commit(cwd, { 'child.js': 'export const child = 1;\n' });
  // Hundreds of unrelated remote branches cost one walk, not two git calls each.
  const history = (await command(cwd, 'rev-list', main)).split('\n');
  const refs = Array.from({ length: 400 }, (_, i) => `create refs/remotes/origin/team/feature-${i} ${history[i % history.length]}\n`).join('');
  await new Promise((resolve, reject) => { const child = execFile('git', ['update-ref', '--stdin'], { cwd }, error => error ? reject(error) : resolve()); child.stdin.end(refs); });
  const started = Date.now();
  const [snapshot] = await pushSnapshots({ cwd, remote: 'origin', remoteUrl: 'https://example.invalid/sphinx.git', input: `refs/heads/child ${head} refs/heads/child ${zero}\n`, config: { ...defaults, branches: ['*'] } });
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.ok([parent, other].includes(snapshot.base));
  assert.ok(snapshot.files.includes('child.js'));
  assert.ok(!snapshot.files.includes('base.js'), 'already-checked history is not re-assessed');
});

// A clone with a pushed feature branch that main moved past after the branch left it,
// the new main commits made in another clone and not fetched here. Any remote works:
// the check against a base branch is plain Git.
async function baseFixture(t) {
  const cwd = await fixture(t);
  const remote = await mkdtemp(join(tmpdir(), 'sphinx-base-remote-'));
  const other = await mkdtemp(join(tmpdir(), 'sphinx-base-other-'));
  t.after(() => Promise.all([rm(remote, { recursive: true, force: true }), rm(other, { recursive: true, force: true })]));
  await command(remote, 'init', '--bare', '-b', 'main');
  await command(cwd, 'remote', 'add', 'origin', remote);
  const forked = await commit(cwd, { 'shared.txt': 'shared\n' });
  await command(cwd, 'push', 'origin', 'main');
  await command(cwd, 'switch', '-c', 'feature');
  const head = await commit(cwd, { 'feature.txt': 'feature\n' });
  await command(cwd, 'push', '--set-upstream', 'origin', 'feature');
  await command(other, 'clone', '-q', remote, '.');
  await command(other, 'config', 'user.name', 'Other'); await command(other, 'config', 'user.email', 'other@example.invalid');
  const later = await commit(other, { 'later.txt': 'later\n', 'shared.txt': 'shared, edited on main\n' });
  await command(other, 'push', 'origin', 'main');
  return { cwd, remote, forked, head, later };
}

test('a check against a base branch covers the range a pull request shows, not the branch tip it fell behind', async t => {
  const f = await baseFixture(t);
  const snapshot = await manualSnapshot({ cwd: f.cwd, config: defaults, base: 'main' });
  assert.deepEqual(snapshot.files, ['feature.txt'], 'commits merged to main since are not changes of this branch');
  assert.equal(snapshot.base, f.forked);
  assert.equal(snapshot.head, f.head);
  assert.deepEqual(snapshot.target, { remote: 'origin', url: f.remote, ref: 'refs/heads/main', mergeBase: true });
  assert.equal(snapshot.sourceRef, 'refs/heads/feature');
  assert.equal(await command(f.cwd, 'cat-file', '-t', f.later), 'commit', 'the base branch history was fetched for the merge base');
  assert.equal(await revalidateSnapshot(snapshot, defaults), true);

  // Without --base nothing changes: a manual push check compares with the destination's
  // current tip, the range a push sends, and is a different checkpoint.
  const manual = await manualSnapshot({ cwd: f.cwd, config: defaults, branch: 'main' });
  assert.equal(manual.base, f.later);
  assert.deepEqual(manual.files, ['feature.txt', 'later.txt', 'shared.txt']);
  assert.equal(Object.hasOwn(manual.target, 'mergeBase'), false);
  assert.notEqual(manual.id, snapshot.id);
});

test('a check against a base branch never stands in for a push, even when the ranges match', async t => {
  const cwd = await fixture(t);
  const remote = await mkdtemp(join(tmpdir(), 'sphinx-base-remote-'));
  t.after(() => rm(remote, { recursive: true, force: true }));
  await command(remote, 'init', '--bare', '-b', 'main');
  await command(cwd, 'remote', 'add', 'origin', remote);
  const forked = await commit(cwd, { 'shared.txt': 'shared\n' });
  await command(cwd, 'push', 'origin', 'main');
  await command(cwd, 'switch', '-c', 'feature');
  await commit(cwd, { 'feature.txt': 'feature\n' });
  const notices = [];
  const checked = await manualSnapshot({ cwd, config: defaults, base: 'main', notice: message => notices.push(message) });
  assert.deepEqual(notices, [], 'a full clone has nothing to fetch, so nothing to announce');
  const pushed = await manualSnapshot({ cwd, config: defaults, branch: 'main' });
  assert.equal(checked.base, forked); assert.equal(pushed.base, forked);
  assert.notEqual(checked.id, pushed.id);
});

test('a check against a base branch in a shallow clone fetches the history it needs to find where the branch left it', async t => {
  const f = await baseFixture(t);
  // CI-style clones: only the branch, or every branch, one commit deep. Neither reaches the fork point.
  for (const args of [['--branch', 'feature'], ['--no-single-branch', '--branch', 'feature']]) {
    const cwd = await mkdtemp(join(tmpdir(), 'sphinx-base-shallow-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await command(cwd, 'clone', '-q', '--depth', '1', ...args, `file://${f.remote}`, '.');
    assert.equal(await command(cwd, 'rev-parse', '--is-shallow-repository'), 'true');
    const notices = [];
    const snapshot = await manualSnapshot({ cwd, config: defaults, base: 'main', notice: message => notices.push(message) });
    assert.equal(snapshot.base, f.forked, `clone ${args.join(' ')}`);
    assert.deepEqual(notices, ['This clone is shallow; fetching the history of origin/main to find where the branch left it…'], 'says why it pauses before fetching');
    assert.deepEqual(snapshot.files, ['feature.txt']);
  }
});

test('a check against a base branch in a shallow clone says what to run when the history cannot be fetched', async t => {
  const f = await baseFixture(t);
  const cwd = await mkdtemp(join(tmpdir(), 'sphinx-base-shallow-'));
  const broken = await mkdtemp(join(tmpdir(), 'sphinx-base-broken-'));
  t.after(() => Promise.all([rm(cwd, { recursive: true, force: true }), rm(broken, { recursive: true, force: true })]));
  await command(cwd, 'clone', '-q', '--depth', '1', '--no-single-branch', '--branch', 'feature', `file://${f.remote}`, '.');
  // The same branches with no objects behind them: listing them works, fetching history does not.
  await command(broken, 'init', '--bare', '-q', '-b', 'main');
  await writeFile(join(broken, 'packed-refs'), await command(f.remote, 'for-each-ref', '--format=%(objectname) %(refname)') + '\n');
  await command(cwd, 'remote', 'set-url', 'origin', `file://${broken}`);
  await assert.rejects(manualSnapshot({ cwd, config: defaults, base: 'main' }),
    /could not fetch the history it needs to find where the branch left origin\/main: the fetch failed or took more than 5 minutes\. Run git fetch --unshallow origin yourself, which has no time limit, then retry\./);
});

test('a check against a base branch in a shallow clone does not stop at an older ancestor that a merged branch reaches', async t => {
  // main A → B → T; feature leaves at B (F0, F1) and merges a side branch that left at A.
  const cwd = await fixture(t);
  const remote = await mkdtemp(join(tmpdir(), 'sphinx-base-remote-'));
  t.after(() => rm(remote, { recursive: true, force: true }));
  await command(remote, 'init', '--bare', '-b', 'main');
  await command(cwd, 'remote', 'add', 'origin', remote);
  await commit(cwd, { 'a.txt': 'a\n' });
  await command(cwd, 'switch', '-c', 'side');
  await commit(cwd, { 'side.txt': 'side\n' });
  await command(cwd, 'switch', 'main');
  const forked = await commit(cwd, { 'b.txt': 'b\n' });
  await command(cwd, 'switch', '-c', 'feature');
  await commit(cwd, { 'f0.txt': 'f0\n' });
  await commit(cwd, { 'f1.txt': 'f1\n' });
  await command(cwd, 'merge', '-q', '--no-edit', 'side');
  await command(cwd, 'switch', 'main');
  await commit(cwd, { 't.txt': 't\n' });
  await command(cwd, 'push', 'origin', 'main', 'feature');
  // Three deep from the merge, the clone stops at F0 (whose parent is B) and at A, so A alone looks shared.
  const clone = await mkdtemp(join(tmpdir(), 'sphinx-base-shallow-'));
  t.after(() => rm(clone, { recursive: true, force: true }));
  await command(clone, 'clone', '-q', '--depth', '3', '--branch', 'feature', `file://${remote}`, '.');
  const notices = [];
  const snapshot = await manualSnapshot({ cwd: clone, config: defaults, base: 'main', notice: message => notices.push(message) });
  assert.equal(snapshot.base, forked, 'where the branch left main, not the side branch fork point');
  assert.deepEqual(snapshot.files, ['f0.txt', 'f1.txt', 'side.txt']);
  assert.equal(notices.length, 1);
});

test('a check against a base branch follows the branch policy, uses the remote it is given, and says what is missing', async t => {
  const f = await baseFixture(t);
  await command(f.cwd, 'push', 'origin', `${f.forked}:refs/heads/release`);
  assert.equal(await manualSnapshot({ cwd: f.cwd, config: defaults, base: 'release' }), null, 'release is not a checked branch by default');
  const release = await manualSnapshot({ cwd: f.cwd, config: { ...defaults, branches: ['main', 'release'] }, base: 'release' });
  assert.equal(release.target.ref, 'refs/heads/release');
  assert.deepEqual(release.files, ['feature.txt']);
  const check = changes => manualSnapshot({ cwd: f.cwd, config: { ...defaults, branches: ['*'] }, ...changes });
  await assert.rejects(check({ base: 'gone' }), /The base branch gone is not on origin\./);
  await assert.rejects(check({ base: 'main', remote: 'missing' }), /--base needs a configured remote; missing is not one/);
  assert.equal(await manualSnapshot({ cwd: f.cwd, config: defaults, base: 'release', remote: 'missing' }), null, 'a branch the policy leaves out needs no remote');
  await assert.rejects(check({ base: 'refs/tags/v1' }), /Invalid base branch: refs\/tags\/v1/);

  // A branch from a fork: it tracks the fork, and the base lives on the upstream remote.
  await command(f.cwd, 'remote', 'rename', 'origin', 'upstream');
  const fork = await mkdtemp(join(tmpdir(), 'sphinx-base-fork-'));
  t.after(() => rm(fork, { recursive: true, force: true }));
  await command(fork, 'init', '--bare', '-b', 'main');
  await command(f.cwd, 'remote', 'add', 'origin', fork);
  await command(f.cwd, 'push', '--set-upstream', 'origin', 'feature');
  const snapshot = await check({ base: 'main', remote: 'upstream' });
  assert.equal(snapshot.target.remote, 'upstream');
  assert.equal(snapshot.base, f.forked);
  assert.deepEqual(snapshot.files, ['feature.txt']);
});

test('pushDestination is where git push sends a branch, read from local config and refs only', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'sphinx-push-destination-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const at = ref => pushDestination(cwd, ref, { env });
  await command(cwd, 'init', '-q', '-b', 'main');
  await command(cwd, '-c', 'user.name=Sphinx', '-c', 'user.email=sphinx@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'start');
  await command(cwd, 'branch', 'topic');
  assert.equal(await at('refs/heads/topic'), null, 'no remote');
  assert.equal(await at('HEAD'), null);
  await command(cwd, 'remote', 'add', 'upstream', 'git@github.com:acme/widgets.git');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'upstream', ref: 'refs/heads/topic', tracked: null, mapped: false }, 'the only remote');
  await command(cwd, 'remote', 'add', 'origin', 'git@github.com:me/widgets.git');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'origin', ref: 'refs/heads/topic', tracked: null, mapped: false }, 'origin among several');
  await command(cwd, 'update-ref', 'refs/remotes/upstream/main', 'HEAD');
  await command(cwd, 'branch', '--set-upstream-to=upstream/main', 'topic');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'upstream', ref: 'refs/heads/topic', tracked: 'refs/heads/main', mapped: false }, 'the tracked remote; simple keeps the name');
  await command(cwd, 'config', 'push.default', 'upstream');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'upstream', ref: 'refs/heads/main', tracked: null, mapped: false }, 'push.default upstream goes to the tracked branch');
  await command(cwd, 'config', 'push.default', 'current');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'upstream', ref: 'refs/heads/topic', tracked: null, mapped: false });
  await command(cwd, 'config', 'push.default', 'nothing');
  assert.equal(await at('refs/heads/topic'), null, 'push.default nothing names no destination');
  await command(cwd, 'config', '--unset', 'push.default');
  await command(cwd, 'config', 'remote.pushDefault', 'origin');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'origin', ref: 'refs/heads/topic', tracked: null, mapped: false }, 'remote.pushDefault: tracking upstream says nothing of the name on origin');
  await command(cwd, 'config', 'remote.origin.push', 'refs/heads/topic:refs/heads/review-me');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'origin', ref: 'refs/heads/review-me', tracked: null, mapped: true }, 'remote.<name>.push maps the name');
  await command(cwd, 'config', 'branch.topic.pushRemote', 'upstream');
  assert.deepEqual(await at('refs/heads/topic'), { remote: 'upstream', ref: 'refs/heads/topic', tracked: 'refs/heads/main', mapped: false }, 'branch.<name>.pushRemote wins');
  await command(cwd, 'config', 'branch.topic.pushRemote', '.');
  assert.equal(await at('refs/heads/topic'), null, 'the "." remote');
});

test('pushDestination follows a push mapping in short or full names to where git push really sends it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sphinx-push-mapping-')), cwd = join(root, 'work');
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const commit = message => command(cwd, '-c', 'user.name=Sphinx', '-c', 'user.email=sphinx@example.invalid', 'commit', '-q', '--allow-empty', '-m', message);
  await command(root, 'init', '-q', '--bare', 'fork.git');
  await command(root, 'init', '-q', '-b', 'main', 'work');
  await commit('start');
  await command(cwd, 'remote', 'add', 'fork', join(root, 'fork.git'));
  await command(cwd, 'push', '-q', 'fork', 'main');
  await command(cwd, 'checkout', '-q', '-b', 'topic');
  await commit('topic');
  for (const [refspec, ref] of [
    ['topic:main', 'refs/heads/main'],
    ['+topic:main', 'refs/heads/main'],
    ['refs/heads/topic:main', 'refs/heads/main'],
    ['topic:refs/heads/main', 'refs/heads/main'],
    ['refs/heads/topic:refs/heads/main', 'refs/heads/main'],
    ['topic:team/new', 'refs/heads/team/new'],
    ['topic:refs/for/main', 'refs/for/main'],
    ['topic', 'refs/heads/topic'],
    ['refs/heads/*:refs/heads/me/*', 'refs/heads/me/topic'],
  ]) {
    await command(cwd, 'config', 'remote.fork.push', refspec);
    assert.deepEqual(await pushDestination(cwd, 'refs/heads/topic', { env }), { remote: 'fork', ref, tracked: null, mapped: true }, refspec);
    assert.ok((await command(cwd, 'push', '--dry-run', '--porcelain')).includes(`refs/heads/topic:${ref}\t`), `git push agrees on ${refspec}`);
  }
  // push.default nothing refuses only a branch that no mapping names.
  await command(cwd, 'config', 'push.default', 'nothing');
  for (const refspec of ['refs/heads/topic:refs/heads/team/new', 'topic:team/new']) {
    await command(cwd, 'config', 'remote.fork.push', refspec);
    assert.deepEqual(await pushDestination(cwd, 'refs/heads/topic', { env }), { remote: 'fork', ref: 'refs/heads/team/new', tracked: null, mapped: true }, `push.default nothing, ${refspec}`);
    assert.ok((await command(cwd, 'push', '--dry-run', '--porcelain')).includes('refs/heads/topic:refs/heads/team/new\t'), `git push agrees on ${refspec} under push.default nothing`);
  }
  await command(cwd, 'config', '--unset', 'remote.fork.push');
  assert.equal(await pushDestination(cwd, 'refs/heads/topic', { env }), null, 'push.default nothing, no mapping');
  await command(cwd, 'config', '--unset', 'push.default');
  await command(cwd, 'config', 'remote.fork.push', 'other:main');
  assert.deepEqual(await pushDestination(cwd, 'refs/heads/topic', { env }), { remote: 'fork', ref: 'refs/heads/topic', tracked: null, mapped: false }, 'a mapping of another branch');
  await command(cwd, 'config', '--add', 'remote.fork.push', 'topic:review-me');
  assert.equal((await pushDestination(cwd, 'refs/heads/topic', { env })).ref, 'refs/heads/review-me', 'among several mappings');
});
