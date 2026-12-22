import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMMENT_MARKER, STATUS_CONTEXT, checkRecord, commentBody, checkedPullRequestBranch, githubRepository, pullRequestPush, runStampJob, scheduleStamp, statusFor, workflowTemplate } from '../src/github.js';
import { DEFAULT_CONFIG, policyHash, validateConfig, validateRepositoryConfig } from '../src/config.js';

const exec = promisify(execFile);
const snapshot = { event: 'pre-push', repoRoot: '/repo', head: 'b'.repeat(40), base: 'a'.repeat(40), stats: { files: 2, additions: 10, deletions: 1 }, target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref: 'refs/heads/feature' } };
const question = (id, prompt) => ({ id, prompt, choices: [], expectedAnswer: 'PRIVATE_KEY_TEXT', rationale: 'PRIVATE_RATIONALE', acceptance: { prediction: 'PRIVATE_PREDICTION', causalReason: 'x' } });
const session = {
  route: { provider: 'claude', model: 'sonnet' }, config: { level: 'standard', distance: 'high' },
  questions: [question('q1', 'What happens on retry?'), question('t2', 'Follow-up: what if the id is new?')],
  attempts: [
    { index: 0, kind: 'answer', prompt: 'What happens on retry?', answer: 'returns the prior result', verdict: 'correct' },
    { index: 1, kind: 'learn', prompt: 'What does a timeout do?', answer: '', verdict: 'incorrect' },
    { index: 1, kind: 'answer', prompt: 'Follow-up: what if the id is new?', answer: 'creates one', verdict: 'correct' },
  ],
};

test('recognizes GitHub remotes only', () => {
  for (const url of ['https://github.com/acme/widgets.git', 'https://x@github.com/acme/widgets', 'git@github.com:acme/widgets.git', 'ssh://git@github.com/acme/widgets.git'])
    assert.deepEqual(githubRepository(url), { host: 'github.com', owner: 'acme', repo: 'widgets' }, url);
  for (const url of ['https://gitlab.com/acme/widgets.git', '/tmp/repo.git', '', 'https://example.invalid/sphinx.git']) assert.equal(githubRepository(url), null, url);
});

test('summaries count first tries like the score and never include answer keys', () => {
  const record = checkRecord({ session, snapshot, outcome: 'passed' });
  assert.deepEqual(record.questions.map(q => [q.prompt, q.tries, q.firstTry]), [['What happens on retry?', 1, true], ['What does a timeout do?', 2, false]]);
  assert.deepEqual(statusFor(record), { state: 'success', description: 'Sphinx stamped · 2 questions, 1 first try' });
  const body = commentBody([record]);
  assert.ok(body.startsWith(COMMENT_MARKER));
  assert.match(body, /claude sonnet/);
  assert.doesNotMatch(body, /PRIVATE_|returns the prior result/);
  assert.match(commentBody([checkRecord({ session, snapshot, outcome: 'passed', includeAnswers: true })]), /> returns the prior result/);
  assert.equal(statusFor(checkRecord({ session: null, snapshot, outcome: 'skipped' })).state, 'failure');
  assert.equal(statusFor(checkRecord({ session: { questions: [], noQuestionReason: 'docs' }, snapshot, outcome: 'passed' })).description, 'Sphinx stamped · no questions needed');
});

async function home(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sphinx-github-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { SPHINX_HOME: dir };
}
const fakeSpawn = calls => (...args) => { calls.push(args); const child = new EventEmitter(); child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child; };
const config = github => ({ ...DEFAULT_CONFIG, github: { ...DEFAULT_CONFIG.github, ...github } });

test('stamping is skipped for other hosts, commits, and when turned off, and never throws', async t => {
  const env = await home(t), calls = [];
  assert.equal(await scheduleStamp({ snapshot: { ...snapshot, target: { ...snapshot.target, url: '/tmp/x.git' } }, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls) }), false);
  assert.equal(await scheduleStamp({ snapshot: { ...snapshot, event: 'pre-commit' }, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls) }), false);
  assert.equal(await scheduleStamp({ snapshot, session, outcome: 'passed', config: config({ status: false }), env, spawnImpl: fakeSpawn(calls) }), false);
  assert.equal(calls.length, 0);
  assert.equal(await scheduleStamp({ snapshot, session, outcome: 'passed', config: config({}), env, spawnImpl: () => { throw new Error('ENOENT'); } }), false);
  assert.equal(await scheduleStamp({ snapshot, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls) }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].detached, true);
  const job = JSON.parse(await readFile(calls[0][1][1], 'utf8'));
  assert.deepEqual({ ...job, branchFile: undefined }, { version: 1, repo: { host: 'github.com', owner: 'acme', repo: 'widgets' }, sha: snapshot.head, branch: 'feature', branchFile: undefined, status: true, comment: false });
});

test('a --base check against upstream from a fork starts the stamp job from the fork the branch is pushed to', async t => {
  const env = await home(t), calls = [];
  const checked = { ...snapshot, sourceRef: 'refs/heads/feature', target: { remote: 'upstream', url: 'git@github.com:acme/widgets.git', ref: 'refs/heads/main', mergeBase: true } };
  const repoOf = async headUrl => {
    calls.length = 0;
    assert.equal(await scheduleStamp({ snapshot: checked, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls), pullRequest: 'feature', headUrl }), true);
    return JSON.parse(await readFile(calls[0][1][1], 'utf8')).repo;
  };
  assert.deepEqual(await repoOf('https://github.com/me/widgets.git'), { host: 'github.com', owner: 'me', repo: 'widgets' });
  assert.deepEqual(await repoOf(null), { host: 'github.com', owner: 'acme', repo: 'widgets' }, 'no push remote: the checked remote, as before');
  assert.deepEqual(await repoOf('git@gitlab.com:me/widgets.git'), { host: 'github.com', owner: 'acme', repo: 'widgets' }, 'a push remote on another host is not where the pull request is');
  calls.length = 0;
  await scheduleStamp({ snapshot, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls), headUrl: 'https://github.com/me/widgets.git' });
  assert.equal(JSON.parse(await readFile(calls[0][1][1], 'utf8')).repo.owner, 'acme', 'a push stamps the repository it went to');
});

function fakeGh(responses) {
  const calls = [];
  const gh = async (args, options) => {
    calls.push({ args, input: options.input });
    for (const [pattern, result] of responses) if (pattern.test(args.join(' '))) return typeof result === 'function' ? result() : result;
    return { ok: false, stdout: '' };
  };
  return { gh, calls };
}

async function job(t, overrides = {}) {
  const env = await home(t);
  const branchFile = join(env.SPHINX_HOME, 'branch.json');
  await writeFile(branchFile, JSON.stringify({ records: [checkRecord({ session, snapshot, outcome: 'passed' })] }));
  return { version: 1, repo: { host: 'github.com', owner: 'acme', repo: 'widgets' }, sha: snapshot.head, branch: 'feature', branchFile, status: true, comment: false, ...overrides };
}
const ok = (stdout = '') => ({ ok: true, stdout });

test('without a gh login nothing is posted', async t => {
  const { gh, calls } = fakeGh([]);
  assert.equal(await runStampJob(await job(t), { gh, wait: async () => {} }), 'not-signed-in');
  assert.equal(calls.length, 1);
});

test('waits for the push to land, then posts the commit status', async t => {
  let polls = 0;
  const { gh, calls } = fakeGh([[/^auth/, ok()], [/commits\//, () => (++polls < 3 ? { ok: false } : ok('sha'))], [/statuses\//, ok()]]);
  assert.equal(await runStampJob(await job(t), { gh, wait: async () => {} }), 'done');
  const status = calls.find(call => /statuses\//.test(call.args.join(' ')));
  assert.deepEqual(status.input, { state: 'success', context: STATUS_CONTEXT, description: 'Sphinx stamped · 2 questions, 1 first try' });
  assert.ok(!calls.some(call => call.args[0] === 'pr'));
});

test('creates the pull request comment once, then edits it in place', async t => {
  const responses = [[/^auth/, ok()], [/commits\//, ok('sha')], [/statuses\//, ok()], [/^api user/, ok('me\n')], [/repos\/acme\/widgets --jq/, ok('')], [/pulls\?state=open/, ok('[{"number":7}]')], [/issues\/comments\/55/, ok('https://github.com/c/55\n')], [/issues\/7\/comments --method POST/, ok('https://github.com/c/new\n')]];
  const first = fakeGh([[/issues\/7\/comments --paginate/, ok('')], ...responses]);
  assert.equal(await runStampJob(await job(t, { comment: true }), { gh: first.gh, wait: async () => {} }), 'done');
  const posted = first.calls.find(call => /--method POST/.test(call.args.join(' ')) && /issues/.test(call.args.join(' ')));
  assert.ok(posted.input.body.startsWith(COMMENT_MARKER));
  assert.equal(first.calls.filter(call => /statuses\//.test(call.args.join(' '))).at(-1).input.target_url, 'https://github.com/c/new');
  const second = fakeGh([[/issues\/7\/comments --paginate/, ok('55\n')], ...responses]);
  await runStampJob(await job(t, { comment: true }), { gh: second.gh, wait: async () => {} });
  assert.ok(second.calls.some(call => /issues\/comments\/55 --method PATCH/.test(call.args.join(' '))));
});

test('a branch without a pull request gives up quietly', async t => {
  const { gh } = fakeGh([[/^auth/, ok()], [/commits\//, ok('sha')], [/statuses\//, ok()], [/repos\/acme\/widgets --jq/, ok('')], [/pulls\?state=open/, ok('[]')]]);
  assert.equal(await runStampJob(await job(t, { comment: true, status: false }), { gh, wait: async () => {}, prTries: 3 }), 'no-pull-request');
});

test('a pass from sphinx check stamps only the pull request from the checked branch while the commit is its latest', async t => {
  const env = await home(t), calls = [];
  const checked = { ...snapshot, target: { ...snapshot.target, ref: 'refs/heads/main' } };
  assert.equal(await scheduleStamp({ snapshot: checked, session, outcome: 'passed', config: config({ comment: true, status: false }), env, spawnImpl: fakeSpawn(calls), pullRequest: 'feature' }), true);
  const scheduled = JSON.parse(await readFile(calls[0][1][1], 'utf8'));
  assert.deepEqual([scheduled.branch, scheduled.latest], ['feature', true]);
  assert.equal(JSON.parse(await readFile(scheduled.branchFile, 'utf8')).ref, 'refs/heads/feature');
  const responses = head => [[/^auth/, ok()], [/commits\//, ok('sha')], [/^api user/, ok('me\n')], [/repos\/acme\/widgets --jq/, ok('')], [/pulls\?state=open&head=acme%3Afeature/, ok(JSON.stringify([{ number: 7, head }]))], [/issues\/7\/comments --paginate/, ok('')], [/issues\/7\/comments --method POST/, ok('https://github.com/c/new\n')], [/pulls\/7 --jq/, ok(`${snapshot.head}\n`)]];
  const moved = fakeGh(responses('c'.repeat(40)));
  assert.equal(await runStampJob(await job(t, { comment: true, status: false, latest: true }), { gh: moved.gh, wait: async () => {} }), 'not-latest');
  assert.ok(!moved.calls.some(call => /--method POST/.test(call.args.join(' '))), 'nothing is posted for an older commit');
  const latest = fakeGh(responses(snapshot.head));
  assert.equal(await runStampJob(await job(t, { comment: true, status: false, latest: true }), { gh: latest.gh, wait: async () => {} }), 'done');
  // With the commit status on, an older commit gets no status either, with or without the comment.
  for (const comment of [false, true]) {
    const stale = fakeGh([[/statuses\//, ok()], ...responses('c'.repeat(40))]);
    assert.equal(await runStampJob(await job(t, { comment, status: true, latest: true }), { gh: stale.gh, wait: async () => {} }), 'not-latest');
    assert.ok(!stale.calls.some(call => /statuses\/|--method POST/.test(call.args.join(' '))), 'nothing is posted for an older commit');
  }
  const current = fakeGh([[/statuses\//, ok()], ...responses(snapshot.head)]);
  assert.equal(await runStampJob(await job(t, { comment: false, status: true, latest: true }), { gh: current.gh, wait: async () => {} }), 'done');
  assert.ok(current.calls.some(call => /statuses\//.test(call.args.join(' '))), 'the latest commit gets its status');
  // The pull request moves on after the first look: the comment is not written, and the status is not updated with its link.
  const later = fakeGh([[/statuses\//, ok()], [/pulls\/7 --jq/, ok(`${'c'.repeat(40)}\n`)], ...responses(snapshot.head)]);
  assert.equal(await runStampJob(await job(t, { comment: true, status: false, latest: true }), { gh: later.gh, wait: async () => {} }), 'not-latest');
  assert.ok(!later.calls.some(call => /issues\/7\/comments --method POST/.test(call.args.join(' '))), 'no comment for a commit that is no longer the latest');
  let heads = 0;
  const between = fakeGh([[/statuses\//, ok()], [/pulls\/7 --jq/, () => ok(`${++heads > 1 ? 'c'.repeat(40) : snapshot.head}\n`)], ...responses(snapshot.head)]);
  assert.equal(await runStampJob(await job(t, { comment: true, status: true, latest: true }), { gh: between.gh, wait: async () => {} }), 'not-latest');
  assert.ok(!between.calls.some(call => call.input?.target_url), 'no linked status once the pull request moved on');
});

test('github settings validate, merge from .sphinxconfig, and stay out of the policy hash', () => {
  assert.throws(() => validateConfig({ ...structuredClone(DEFAULT_CONFIG), github: { status: 'yes' } }), /github/);
  assert.throws(() => validateConfig({ ...structuredClone(DEFAULT_CONFIG), github: { extra: true } }), /github/);
  assert.doesNotThrow(() => validateRepositoryConfig({ github: { comment: true } }));
  assert.equal(policyHash(DEFAULT_CONFIG), policyHash({ ...DEFAULT_CONFIG, github: { status: false, comment: true, answers: true } }));
});

test('the PR comment carries an encoded stamp for the pushed commit, and only this person\u2019s comment is edited', async t => {
  const responses = [[/^auth/, ok()], [/commits\//, ok('sha')], [/^api user/, ok('me\n')], [/repos\/acme\/widgets --jq/, ok('')], [/pulls\?state=open/, ok('[{"number":7}]')], [/issues\/7\/comments --paginate/, ok('')], [/issues\/7\/comments --method POST/, ok('https://github.com/c/new\n')]];
  const { gh, calls } = fakeGh(responses);
  await runStampJob(await job(t, { comment: true, status: false }), { gh, wait: async () => {} });
  const lookup = calls.find(call => /comments --paginate/.test(call.args.join(' ')));
  assert.match(lookup.args.join(' '), /\.user\.login == "me"/);
  const body = calls.find(call => /--method POST/.test(call.args.join(' '))).input.body;
  const { parseStamp } = await import('../action/index.mjs');
  const stamp = parseStamp(body);
  assert.equal(stamp.head, snapshot.head); assert.equal(stamp.outcome, 'passed');
  assert.deepEqual(stamp.questions.map(q => q.firstTry), [true, false]);
  assert.doesNotMatch(JSON.stringify(stamp), /PRIVATE_|returns the prior result/, 'no answers or answer keys');
});

test('from a fork, the stamp goes to the upstream pull request', async t => {
  const { gh, calls } = fakeGh([[/^auth/, ok()], [/commits\//, ok('sha')], [/^api user/, ok('me\n')], [/repos\/acme\/widgets --jq/, ok('upstream/widgets\n')],
    [/repos\/acme\/widgets\/pulls\?/, ok('[]')], [/repos\/upstream\/widgets\/pulls\?state=open&head=acme%3Afeature/, ok('[{"number":9}]')],
    [/upstream\/widgets\/issues\/9\/comments --paginate/, ok('')], [/upstream\/widgets\/issues\/9\/comments --method POST/, ok('https://github.com/c/9\n')]]);
  assert.equal(await runStampJob(await job(t, { comment: true, status: false }), { gh, wait: async () => {} }), 'done');
  assert.ok(calls.some(call => /upstream\/widgets\/issues\/9\/comments --method POST/.test(call.args.join(' '))));
});

test('a pass from sphinx check on a fork branch stamps the upstream pull request while the commit is its head', async t => {
  const head = JSON.stringify([{ number: 9, head: snapshot.head }]);
  const { gh, calls } = fakeGh([[/^auth/, ok()], [/repos\/me\/widgets\/commits\//, ok('sha')], [/^api user/, ok('me\n')], [/repos\/me\/widgets --jq/, ok('acme/widgets\n')],
    [/repos\/me\/widgets\/pulls\?/, ok('[]')], [/repos\/acme\/widgets\/pulls\?state=open&head=me%3Afeature/, ok(head)], [/acme\/widgets\/pulls\/9 --jq/, ok(`${snapshot.head}\n`)],
    [/acme\/widgets\/issues\/9\/comments --paginate/, ok('')], [/acme\/widgets\/issues\/9\/comments --method POST/, ok('https://github.com/c/9\n')]]);
  const forked = await job(t, { repo: { host: 'github.com', owner: 'me', repo: 'widgets' }, comment: true, status: false, latest: true });
  assert.equal(await runStampJob(forked, { gh, wait: async () => {} }), 'done');
  assert.ok(calls.some(call => /acme\/widgets\/issues\/9\/comments --method POST/.test(call.args.join(' '))));
});

test('a repository running the Sphinx Action gets the comment instead of a commit status', async t => {
  const env = await home(t), calls = [];
  const repoRoot = join(env.SPHINX_HOME, 'repo');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(repoRoot, '.github', 'workflows'), { recursive: true });
  await writeFile(join(repoRoot, '.github', 'workflows', 'sphinx.yml'), 'jobs:\n  stamp:\n    steps:\n      - uses: someone/sphinx/action@v1\n');
  assert.equal(await scheduleStamp({ snapshot: { ...snapshot, repoRoot }, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls) }), true);
  const job = JSON.parse(await readFile(calls[0][1].at(-1), 'utf8'));
  assert.deepEqual([job.status, job.comment], [false, true]);
  calls.length = 0;
  await scheduleStamp({ snapshot: { ...snapshot, repoRoot }, session, outcome: 'passed', config: config({}), env, spawnImpl: fakeSpawn(calls), post: false });
  assert.equal(calls.length, 0, 'turning the toggle off posts nothing');
});

test('the workflow template pins the Action to the release tag, never runs pull request code, and lets a started run finish', () => {
  const text = workflowTemplate('1.2.3');
  assert.match(text, /\n {6}- uses: parthh01\/sphinx\/action@v1\.2\.3\n/);
  assert.match(text, /\npermissions:\n {2}checks: write\n {2}pull-requests: read\n {2}issues: read\n(?! )/);
  assert.match(text, /\n {2}cancel-in-progress: false\n/, 'a comment must not cancel a run that has already started');
  assert.doesNotMatch(text, /checkout|\brun:/, 'it never checks out or runs pull request code');
});

test('a check against a base branch is for the checked branch pull request into that base, whatever the base is', async () => {
  const checked = (ref, sourceRef) => ({ ...snapshot, sourceRef, target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref, mergeBase: true } });
  assert.equal(await pullRequestPush(checked('refs/heads/main', 'refs/heads/feature')), true, 'the page offers the stamp although main is the default branch');
  assert.equal(await pullRequestPush(checked('refs/heads/release', 'refs/heads/feature')), true);
  assert.equal(await pullRequestPush(checked('refs/heads/main', 'refs/heads/main')), false, 'main against itself has no pull request');
  assert.equal(await pullRequestPush(checked('refs/heads/main', 'HEAD')), false, 'a detached HEAD names no branch');
  assert.equal(await pullRequestPush({ ...checked('refs/heads/main', 'refs/heads/feature'), target: { remote: 'origin', url: 'https://gitlab.com/acme/widgets.git', ref: 'refs/heads/main', mergeBase: true } }), false, 'no stamp outside GitHub');
});

// A real repository whose origin is acme/widgets with main as its default branch, so
// nothing depends on a checkout that happens to exist on the machine.
async function widgetsRepository(t) {
  const root = await mkdtemp(join(tmpdir(), 'sphinx-github-repo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // The resolver runs Git with process.env, so isolate it too from the developer's Git config
  // (a global remote.pushDefault or push.default would change where Git pushes).
  for (const [name, value] of Object.entries({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' })) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const git = (...args) => exec('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Sphinx test', '-c', 'user.email=sphinx@example.invalid', ...args], { cwd: root, env: process.env });
  await git('init', '-q', '-b', 'main');
  await git('commit', '-q', '--allow-empty', '-m', 'start');
  await git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  return { root, git };
}

const stampedRef = async snapshot => (await checkedPullRequestBranch(snapshot))?.ref;

test('a pass from sphinx check stamps the destination pull request, or the checked branch one against the default branch or a --base', async t => {
  const { root } = await widgetsRepository(t);
  const at = (ref, sourceRef, extra = {}) => ({ ...snapshot, repoRoot: root, sourceRef, target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref, ...extra } });
  assert.equal(await stampedRef(at('refs/heads/feature', 'refs/heads/feature')), 'refs/heads/feature', 'a check of a push to feature');
  assert.equal(await stampedRef(at('refs/heads/main', 'refs/heads/feature')), 'refs/heads/feature', '--branch main from feature');
  assert.equal(await stampedRef(at('refs/heads/release', 'refs/heads/feature', { mergeBase: true })), 'refs/heads/feature', '--base release: the pull request from feature, not one from release');
  assert.equal(await stampedRef(at('refs/heads/main', 'refs/heads/main', { mergeBase: true })), undefined);
});

test('a pass from sphinx check stamps the pull request by the name the checked branch has on GitHub', async t => {
  const { root, git } = await widgetsRepository(t);
  await git('branch', 'local-feature');
  await git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
  await git('branch', '--set-upstream-to=origin/feature', 'local-feature');
  const at = (ref, extra = {}) => ({ ...snapshot, repoRoot: root, sourceRef: 'refs/heads/local-feature', target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref, ...extra } });
  assert.equal(await stampedRef(at('refs/heads/main', { mergeBase: true })), 'refs/heads/feature', '--base main: local-feature tracks origin/feature');
  assert.equal(await stampedRef(at('refs/heads/main')), 'refs/heads/feature', '--branch main from local-feature');
  // Tracking a branch in another repository (a fork) says nothing of its name in this one.
  await git('remote', 'add', 'fork', 'git@github.com:someone/widgets.git');
  await git('update-ref', 'refs/remotes/fork/feature', 'HEAD');
  await git('branch', '--set-upstream-to=fork/feature', 'local-feature');
  assert.equal(await stampedRef(at('refs/heads/main')), 'refs/heads/local-feature', '--branch main; a --base check goes through the fork, below');
  await git('branch', '--unset-upstream', 'local-feature');
  assert.equal(await stampedRef(at('refs/heads/main', { mergeBase: true })), 'refs/heads/local-feature', 'no upstream: its own name');
});

test('a --base check from a fork stamps the pull request from the fork, by the name the branch is pushed under', async t => {
  const { root, git } = await widgetsRepository(t);
  // Pin push.default, so that a developer's global setting cannot change where Git pushes.
  await git('config', 'push.default', 'simple');
  await git('remote', 'add', 'fork', 'https://github.com/me/widgets.git');
  await git('remote', 'set-url', '--push', 'fork', 'git@github.com:me/widgets.git');
  await git('branch', 'local-feature');
  const base = { ...snapshot, repoRoot: root, sourceRef: 'refs/heads/local-feature', target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref: 'refs/heads/main', mergeBase: true } };
  const fork = { ref: 'refs/heads/local-feature', headUrl: 'git@github.com:me/widgets.git' };
  assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/local-feature', headUrl: null }, 'pushed nowhere: the checked remote, as before');
  await git('update-ref', 'refs/remotes/fork/feature', 'HEAD');
  await git('branch', '--set-upstream-to=fork/feature', 'local-feature');
  assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/feature', headUrl: fork.headUrl }, 'tracks fork/feature: the fork, by its name there, with the push URL');
  assert.deepEqual(await checkedPullRequestBranch({ ...base, target: { ...base.target, mergeBase: undefined } }), { ref: 'refs/heads/local-feature', headUrl: null }, '--branch main: unchanged');
  // A triangular workflow: the branch tracks the branch it merges into, and is pushed to the fork under its own name.
  await git('branch', '--set-upstream-to=origin/main', 'local-feature');
  await git('config', 'branch.local-feature.pushRemote', 'fork');
  assert.deepEqual(await checkedPullRequestBranch(base), fork, 'branch.<name>.pushRemote, not the tracked main');
  await git('config', '--unset', 'branch.local-feature.pushRemote');
  await git('config', 'remote.pushDefault', 'fork');
  assert.deepEqual(await checkedPullRequestBranch(base), fork, 'remote.pushDefault');
  await git('config', '--unset', 'remote.pushDefault');
  assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/local-feature', headUrl: null }, 'pushed to origin, tracking origin/main: its own name, never main');
  // remote.<name>.push names the branch on the fork, whatever it tracks.
  await git('config', 'remote.pushDefault', 'fork');
  await git('config', 'remote.fork.push', 'refs/heads/local-feature:refs/heads/review-me');
  assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/review-me', headUrl: fork.headUrl }, 'remote.pushDefault and remote.<name>.push');
  for (const refspec of ['refs/heads/local-feature:refs/heads/main', 'local-feature:main']) {
    await git('config', 'remote.fork.push', refspec);
    assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/main', headUrl: fork.headUrl }, `${refspec}: the fork's main, which is not the checked main`);
  }
  await git('config', '--unset', 'remote.pushDefault');
  await git('config', '--unset', 'remote.fork.push');
  await git('config', 'branch.local-feature.pushRemote', 'elsewhere');
  await git('remote', 'add', 'elsewhere', 'git@gitlab.com:me/widgets.git');
  assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/local-feature', headUrl: null }, 'pushed to another host: the checked remote');
});

test('a --base check from a fork finds the fork when Git pushes to its default remote, which it does not name', async t => {
  // Here origin is the fork and upstream the checked repository; local-feature tracks nothing.
  const { root, git } = await widgetsRepository(t);
  await git('remote', 'rename', 'origin', 'fork');
  await git('remote', 'set-url', 'fork', 'git@github.com:me/widgets.git');
  await git('config', 'push.default', 'current');
  await git('branch', 'local-feature');
  const base = { ...snapshot, repoRoot: root, sourceRef: 'refs/heads/local-feature', target: { remote: 'upstream', url: 'git@github.com:acme/widgets.git', ref: 'refs/heads/main', mergeBase: true } };
  const fork = { ref: 'refs/heads/local-feature', headUrl: 'git@github.com:me/widgets.git' };
  assert.deepEqual(await checkedPullRequestBranch(base), fork, 'the only remote, whatever its name');
  await git('remote', 'add', 'upstream', 'git@github.com:acme/widgets.git');
  assert.deepEqual(await checkedPullRequestBranch(base), { ref: 'refs/heads/local-feature', headUrl: null }, 'several remotes, none named origin: Git pushes nowhere');
  await git('remote', 'rename', 'fork', 'origin');
  assert.deepEqual(await checkedPullRequestBranch(base), fork, 'origin, among several');
});

test('a pass from sphinx check names the branch as it is on the remote, not by its tracking ref there', async t => {
  const { root, git } = await widgetsRepository(t);
  await git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/cache/*');
  await git('branch', 'local-feature');
  await git('config', 'branch.local-feature.remote', 'origin');
  await git('config', 'branch.local-feature.merge', 'refs/heads/review');
  await git('update-ref', 'refs/remotes/origin/cache/review', 'HEAD');
  const base = { ...snapshot, repoRoot: root, sourceRef: 'refs/heads/local-feature', target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref: 'refs/heads/main', mergeBase: true } };
  await git('config', 'push.default', 'upstream');
  assert.equal(await stampedRef(base), 'refs/heads/review', 'push.default=upstream: the tracked branch');
  await git('config', 'push.default', 'current');
  assert.equal(await stampedRef(base), 'refs/heads/local-feature', 'push.default=current: its own name, not cache/local-feature');
  await git('config', 'remote.origin.push', 'refs/heads/local-feature:refs/heads/reviewed');
  assert.equal(await stampedRef(base), 'refs/heads/reviewed', 'a push refspec: where it maps the branch, not cache/reviewed');
  for (const refspec of ['refs/heads/local-feature:refs/for/main', 'local-feature:refs/for/main']) {
    await git('config', 'remote.origin.push', refspec);
    assert.equal(await stampedRef(base), 'refs/heads/local-feature', `${refspec} names no branch: its own name`);
  }
  // A fetch refspec that covers only review leaves %(push) empty; push.default still decides.
  await git('config', '--unset', 'remote.origin.push');
  await git('config', 'remote.origin.fetch', '+refs/heads/review:refs/remotes/origin/review');
  await git('update-ref', 'refs/remotes/origin/review', 'HEAD');
  assert.equal(await stampedRef(base), 'refs/heads/local-feature', 'push.default=current, no tracking ref for the push: its own name, not review');
  await git('config', 'push.default', 'upstream');
  assert.equal(await stampedRef(base), 'refs/heads/review', 'push.default=upstream: still the tracked branch');
});

test('a check against the default branch of a branch pushed to a fork stamps the branch it tracks, as before --base', async t => {
  const { root, git } = await widgetsRepository(t);
  await git('config', 'push.default', 'simple');
  await git('remote', 'add', 'fork', 'git@github.com:me/widgets.git');
  await git('branch', 'local-feature');
  await git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
  await git('branch', '--set-upstream-to=origin/feature', 'local-feature');
  await git('config', 'branch.local-feature.pushRemote', 'fork');
  const at = (extra = {}) => ({ ...snapshot, repoRoot: root, sourceRef: 'refs/heads/local-feature', target: { remote: 'origin', url: 'git@github.com:acme/widgets.git', ref: 'refs/heads/main', ...extra } });
  assert.deepEqual(await checkedPullRequestBranch(at()), { ref: 'refs/heads/feature', headUrl: null }, '--branch main: origin/feature, as before');
  assert.deepEqual(await checkedPullRequestBranch(at({ mergeBase: true })), { ref: 'refs/heads/local-feature', headUrl: 'git@github.com:me/widgets.git' }, '--base main: the fork');
});
