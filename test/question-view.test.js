import test from 'node:test';
import assert from 'node:assert/strict';
import { composePrompt, locateLine, questionView, viewText } from '../src/question-view.js';
import { NEW_QUESTION_SCHEMA, STRUCTURED_QUESTION_SCHEMA, validateNewQuestion, validateQuestion } from '../src/evaluator.js';

const diff = {
  tool: 'read_diff', args: { path: 'src/cancel.ts' },
  result: { path: 'src/cancel.ts', revision: 'base..head', text: [
    'diff --git a/x b/y', '--- a/x', '+++ b/y',
    '@@ -10,4 +10,5 @@ export async function cancel()',
    '   const targets = await resolve(id)',
    '-  if (!targets.length) return',
    "+  if (result.kind === 'ambiguous') {",
    '+    throw new DataConflictException(id)',
    '+  }',
    '   for (const target of targets) {',
  ].join('\n') },
};
const page = {
  tool: 'read_file', args: { path: 'src/handler.ts', revision: 'head', startLine: 80 },
  result: { path: 'src/handler.ts', revision: 'head', startLine: 80, endLine: 84, text: '    try {\n      await cancel(record)\n    } catch (error) {\n      failed.push(record.id)\n    }\n' },
};
const evidence = [diff, page];

test('a pointer finds its line from the exact source line it quotes, on the side it names', () => {
  assert.equal(locateLine(evidence, { path: 'src/handler.ts', side: 'head', anchor: '} catch (error) {' }), 82, 'a page counts from its startLine');
  assert.equal(locateLine(evidence, { path: 'src/cancel.ts', side: 'head', anchor: "if (result.kind === 'ambiguous') {" }), 11, 'an added line takes its new-side number');
  assert.equal(locateLine(evidence, { path: 'src/cancel.ts', side: 'base', anchor: 'if (!targets.length) return' }), 11, 'a removed line takes its old-side number');
  assert.equal(locateLine(evidence, { path: 'src/cancel.ts', side: 'head', anchor: 'for (const target of targets) {' }), 14, 'a context line follows the new side');
  assert.equal(locateLine(evidence, { path: 'src/cancel.ts', side: 'base', anchor: 'for (const target of targets) {' }), 12, 'and the old side');
});

test('a pointer gets no line rather than a guessed one', () => {
  assert.equal(locateLine(evidence, { path: 'src/cancel.ts', side: 'head', anchor: 'return null' }), null, 'unknown text');
  assert.equal(locateLine(evidence, { path: 'src/cancel.ts', side: 'base', anchor: "if (result.kind === 'ambiguous') {" }), null, 'an added line has no base number');
  assert.equal(locateLine(evidence, { path: 'src/other.ts', side: 'head', anchor: '} catch (error) {' }), null, 'another path');
  const twice = { ...page, result: { ...page.result, startLine: 1, text: '}\n}\n' } };
  assert.equal(locateLine([twice], { path: 'src/handler.ts', side: 'head', anchor: '}' }), null, 'a line that appears twice is ambiguous');
  const fromOffset = { ...page, args: { path: 'src/handler.ts', offset: 12 }, result: { ...page.result, startLine: 3, text: 'catch (error) {\n  next()\n' } };
  assert.equal(locateLine([fromOffset], { path: 'src/handler.ts', side: 'head', anchor: 'catch (error) {' }), null, 'a page read from a byte offset may start mid-line');
});

test('an added or deleted file, whose diff has no @@ header, still numbers its lines from 1', () => {
  const added = { tool: 'read_diff', args: { path: 'src/fresh.ts' }, result: { path: 'src/fresh.ts', revision: 'base..head', offset: 0, text: '--- /dev/null\n+++ "b/src/fresh.ts"\n+alpha\n+beta\n' } };
  const removed = { tool: 'read_diff', args: { path: 'src/gone.ts' }, result: { path: 'src/gone.ts', revision: 'base..head', offset: 0, text: 'File modes: 100644 -> (absent)\n--- "a/src/gone.ts"\n+++ /dev/null\n-first\n-second\n\\ No newline at end of file\n' } };
  assert.equal(locateLine([added], { path: 'src/fresh.ts', side: 'head', anchor: 'beta' }), 2);
  assert.equal(locateLine([added], { path: 'src/fresh.ts', side: 'base', anchor: 'beta' }), null, 'an added file has no code before the change');
  assert.equal(locateLine([removed], { path: 'src/gone.ts', side: 'base', anchor: 'second' }), 2);
  const later = { ...added, args: { path: 'src/fresh.ts', offset: 40 }, result: { ...added.result, offset: 40, text: '--- x\n+++ y\n+beta\n' } };
  assert.equal(locateLine([later], { path: 'src/fresh.ts', side: 'head', anchor: 'beta' }), null, 'a later page cannot tell where it starts, so it gives no number');
});

test('a page that stops inside a line does not match its last fragment, but a page that ends on a whole line does', () => {
  const cutDiff = { tool: 'read_diff', args: { path: 'src/fresh.ts' }, result: { path: 'src/fresh.ts', revision: 'base..head', offset: 0, partialLine: true, truncated: true, text: '--- /dev/null\n+++ "b/src/fresh.ts"\n+alpha\n+return result' } };
  assert.equal(locateLine([cutDiff], { path: 'src/fresh.ts', side: 'head', anchor: 'return result' }), null, 'the source line may be return result.value;');
  assert.equal(locateLine([cutDiff], { path: 'src/fresh.ts', side: 'head', anchor: 'alpha' }), 1, 'the complete lines before it still match');
  assert.equal(locateLine([{ ...cutDiff, result: { ...cutDiff.result, partialLine: false } }], { path: 'src/fresh.ts', side: 'head', anchor: 'return result' }), 2, 'a whole last line still matches');
  const cutHunk = { ...diff, result: { ...diff.result, partialLine: true, truncated: true, text: '@@ -10,2 +10,2 @@\n   const targets = await resolve(id)\n-  if (!targets' } };
  assert.equal(locateLine([cutHunk], { path: 'src/cancel.ts', side: 'base', anchor: 'if (!targets' }), null, 'nor in an ordinary hunk');
  const cutPage = { ...page, result: { ...page.result, partialLine: true, truncated: true, text: '    try {\n      await cancel' } };
  assert.equal(locateLine([cutPage], { path: 'src/handler.ts', side: 'head', anchor: 'await cancel' }), null, 'nor in a file page');
  assert.equal(locateLine([cutPage], { path: 'src/handler.ts', side: 'head', anchor: 'try {' }), 80);
  assert.equal(locateLine([{ ...cutPage, result: { ...cutPage.result, partialLine: false } }], { path: 'src/handler.ts', side: 'head', anchor: 'await cancel' }), 81, 'a file whose last line has no newline still matches it');
});

test('a file page that continues after a whole line numbers its first line', () => {
  const at = (offset, startLine, text, more = {}) => ({ tool: 'read_file', args: { path: 'a.js', ...(offset ? { offset } : {}) }, result: { path: 'a.js', revision: 'head', offset, startLine, text, nextOffset: null, partialLine: false, ...more } });
  const pointer = { path: 'a.js', side: 'head', anchor: 'next()' };
  const first = at(0, 1, 'start()\nmiddle()\n', { nextOffset: 17 }), second = at(17, 3, 'next()\nend()\n');
  assert.equal(locateLine([first, second], pointer), 3, 'the page before it ended on a whole line');
  assert.equal(locateLine([second], pointer), null, 'without that page the first line may be a fragment');
  assert.equal(locateLine([at(0, 1, 'start()\nmiddle()\nawait ', { nextOffset: 23, partialLine: true }), at(23, 3, 'next()\nend()\n')], pointer), null, 'it is one when the page before it stopped inside the line');
  assert.equal(locateLine([at(0, 1, 'next()\nmiddle()\n', { nextOffset: 16 }), at(16, 3, 'next()\n')], pointer), null, 'a repeat at the page boundary is ambiguous');
  assert.equal(locateLine([at(0, 1, 'next()\n'), at(500, 101, 'next()\n')], pointer), null, 'and so is a repeat whose own line is uncertain');
});

test('a repeat on a later diff page, before any hunk header, makes the anchor ambiguous on the sides that line is on', () => {
  const start = { ...diff, result: { ...diff.result, offset: 0, text: '@@ -1,9 +1,9 @@\n }\n x\n' } };
  const later = text => ({ tool: 'read_diff', args: { path: 'src/cancel.ts', offset: 24 }, result: { ...diff.result, offset: 24, text } });
  const line = (side, text, anchor = '}') => locateLine([start, later(text)], { path: 'src/cancel.ts', side, anchor });
  assert.deepEqual([line('head', ' }\n'), line('base', ' }\n')], [null, null], 'a context line is on both sides');
  assert.deepEqual([line('head', '+}\n'), line('base', '+}\n')], [null, 1], 'an added line only on head');
  assert.deepEqual([line('head', '-}\n'), line('base', '-}\n')], [1, null], 'a removed line only on base');
  assert.equal(line('head', ' y\n'), 1, 'other lines there change nothing');
  assert.equal(line('head', ' y\n@@ -40,1 +50,1 @@\n z\n', 'z'), 50, 'numbering resumes at the next hunk header');
});

// The pages read_diff returns for a text cut at these byte offsets.
const cutPages = (text, ...cuts) => [0, ...cuts].map((offset, index) => {
  const bytes = Buffer.from(text), end = cuts[index] ?? bytes.length, page = bytes.subarray(offset, end).toString();
  return { tool: 'read_diff', args: { path: 'a.js', ...(offset ? { offset } : {}) }, result: { path: 'a.js', revision: 'base..head', offset, text: page, nextOffset: end < bytes.length ? end : null, partialLine: end < bytes.length && !page.endsWith('\n') } };
});

test('pages that touch or overlap are read as one text, so a cut never hides, invents or misnumbers a line', () => {
  const at = (evidence, anchor) => locateLine(evidence, { path: 'a.js', side: 'head', anchor });
  const start = '@@ -1,3 +1,3 @@\n one()\n const s = "', header = cutPages(`${start}@@ -90 +90 @@";\n target()\n`, start.length);
  assert.equal(at(header, 'target()'), 3, 'the rest of a cut line is not a hunk header, even if it looks like one');
  assert.equal(at(header.slice(1), 'target()'), null, 'nor when the page before it was not kept');
  assert.equal(at(cutPages('@@ -1,3 +1,3 @@\n go()\n x\n go()\n', 27), 'go()'), null, 'a repeat that a cut splits is still a repeat');
  const text = '@@ -5,3 +5,3 @@\n é()\n two()\n three()\n';
  const [first, second] = cutPages(text, Buffer.byteLength(text) - 6);
  assert.equal(at([second, first], 'three()'), 7, 'a cut line is whole again, in whatever order the pages were read');
  assert.equal(at([first, ...cutPages(text)], 'three()'), 7, 'a longer page that overlaps completes a shorter one');
});

test('the view lists the question first, then facts, figure and pointers, and the stored prompt carries no line numbers', () => {
  const question = {
    question: 'What does the handler return for this batch? Why?',
    situation: ['Record A resolves as `ambiguous`.', ' Record B resolves normally. '],
    figure: '\nA: resolve -> ambiguous -> ?\nB: resolve -> resolved  -> ?\n',
    code: [
      { path: 'src/handler.ts', side: 'head', anchor: '} catch (error) {', note: 'per-record catch' },
      { path: 'src/cancel.ts', side: 'base', anchor: 'if (!targets.length) return', note: 'removed early return' },
    ],
  };
  const view = questionView(question, evidence);
  assert.deepEqual(view.situation, ['Record A resolves as `ambiguous`.', 'Record B resolves normally.']);
  assert.equal(view.figure, 'A: resolve -> ambiguous -> ?\nB: resolve -> resolved  -> ?');
  assert.deepEqual(view.code.map(pointer => pointer.line), [82, 11]);
  assert.equal(viewText(view), [
    'What does the handler return for this batch? Why?',
    '- Record A resolves as `ambiguous`.\n- Record B resolves normally.',
    'A: resolve -> ambiguous -> ?\nB: resolve -> resolved  -> ?',
    'Read:\n- src/handler.ts:82 — per-record catch\n- src/cancel.ts:11 (before your change) — removed early return',
  ].join('\n\n'));
  assert.match(composePrompt(question), /Read:\n- src\/handler\.ts — per-record catch\n- src\/cancel\.ts \(before your change\)/);
  assert.equal(questionView({ prompt: 'An older question.' }, evidence), null);
});

const laidOut = {
  id: 'batch', concept: 'Per-record failure', prompt: 'Model text that is never shown.', choices: [],
  expectedAnswer: 'Only A is returned.', rationale: 'The catch records A and the loop continues.',
  evidence: [{ path: 'src/handler.ts', reason: 'The per-record catch.' }],
  acceptance: { prediction: 'Only A is returned as failed.', causalReason: 'Each record has its own catch.' },
  question: 'What does the handler return for this batch? Why?', situation: ['Record A resolves as `ambiguous`.'], figure: '',
  code: [{ path: 'b/src/handler.ts:82', side: 'head', anchor: '} catch (error) {', note: 'per-record catch' }],
};
const paths = new Set(['src/handler.ts', 'src/cancel.ts']);
const structured = { structured: true };

test('a laid-out question shows only what its layout says, and its pointers name supplied paths', () => {
  const checked = validateNewQuestion(laidOut, paths, structured);
  assert.equal(checked.prompt, 'What does the handler return for this batch? Why?\n\n- Record A resolves as `ambiguous`.\n\nRead:\n- src/handler.ts — per-record catch');
  assert.equal(checked.code[0].path, 'src/handler.ts', 'a decorated path is stored as the supplied path');
  assert.deepEqual(validateQuestion(checked, paths, structured).code, checked.code, 'a stored laid-out question stays valid');
  assert.throws(() => validateNewQuestion({ ...laidOut, code: [{ ...laidOut.code[0], path: 'src/secret.ts' }] }, paths, structured), /does not cite as evidence/);
  assert.throws(() => validateNewQuestion({ ...laidOut, code: [{ ...laidOut.code[0], side: 'left' }] }, paths, structured), /head or base/);
  assert.throws(() => validateNewQuestion({ ...laidOut, situation: undefined }, paths, structured), /needs all of question, situation, figure and code/);
  assert.throws(() => validateNewQuestion({ ...laidOut, situation: ['a', 'b', 'c', 'd', 'e'] }, paths, structured), /1 to 4 short facts/);
  assert.throws(() => validateNewQuestion({ ...laidOut, situation: [] }, paths, structured), /1 to 4 short facts/);
  assert.throws(() => validateNewQuestion({ ...laidOut, code: [] }, paths, structured), /1 to 3 places to read/);
});

test('a pointer names a path its question cites, so grading, which keeps only that evidence, can check the question', () => {
  // src/cancel.ts was observed, so it is a supplied path, but this question cites only src/handler.ts.
  const uncited = { ...laidOut, code: [{ path: 'src/cancel.ts', side: 'head', anchor: 'for (const target of targets) {', note: 'the loop' }] };
  assert.throws(() => validateNewQuestion(uncited, paths, structured), /does not cite as evidence: "src\/cancel\.ts"/);
  const cited = validateNewQuestion({ ...uncited, evidence: [...laidOut.evidence, { path: 'src/cancel.ts', reason: 'The loop.' }] }, paths, structured);
  assert.equal(cited.code[0].path, 'src/cancel.ts');
  // A question stored before this rule still grades: grading passes only the cited paths, and its pointers only present it.
  const stored = { ...validateNewQuestion(laidOut, paths, structured), code: uncited.code };
  assert.deepEqual(validateQuestion(stored, new Set(['src/handler.ts'])).code, uncited.code);
});

test('a model that skips the layout still gives a usable prompt-only question', () => {
  const { question, situation, figure, code, ...plain } = laidOut;
  const checked = validateNewQuestion({ ...plain, question: null, situation: null, figure: null, code: null }, paths, structured);
  assert.equal(checked.prompt, 'Model text that is never shown.');
  assert.equal(Object.hasOwn(checked, 'question'), false);
  assert.deepEqual(STRUCTURED_QUESTION_SCHEMA.required, ['id', 'concept', 'prompt', 'choices', 'expectedAnswer', 'rationale', 'evidence', 'acceptance']);
  for (const key of ['question', 'situation', 'figure', 'code']) assert.ok(STRUCTURED_QUESTION_SCHEMA.properties[key], `${key} is offered to the model`);
});

test('the default prose style neither asks for a layout nor keeps one a model sends anyway', () => {
  for (const key of ['question', 'situation', 'figure', 'code']) assert.equal(Object.hasOwn(NEW_QUESTION_SCHEMA.properties, key), false, `${key} is not offered in prose`);
  const checked = validateNewQuestion(laidOut, paths);
  assert.equal(checked.prompt, 'Model text that is never shown.', 'the prose prompt is shown as written');
  for (const key of ['question', 'situation', 'figure', 'code']) assert.equal(Object.hasOwn(checked, key), false);
  assert.equal(questionView(checked, []), null, 'surfaces show the prompt');
  assert.doesNotThrow(() => validateNewQuestion({ ...laidOut, situation: undefined }, paths), 'a partial layout is simply dropped');
});
