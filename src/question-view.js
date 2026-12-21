// How a question is shown: the question itself first, a few short facts that set up the scenario, an optional monospace
// figure with "?" where the reader predicts, and pointers to where to start reading the code. The evaluator writes these
// fields; Sphinx composes the plain-text prompt from them, and finds each pointer's line number itself by looking its
// anchor (an exact source line) up in the review's observations, because models copy a line far more reliably than they
// count to it. A pointer whose anchor is not found, or matches several lines, is shown without a number.

export const SIDES = ['head', 'base'];

const trimmed = value => String(value ?? '').trim();
const sameLine = (source, anchor) => source.trim() === anchor;

// The pages of one text (a file on one side, or a diff) joined where they touch or overlap, in order. A page can start or
// stop inside a line, and a diff page can start inside a hunk, so lines are only read from the joined text.
function joinedPages(pages) {
  const runs = [];
  const placed = pages.map(({ args, result }) => {
    // A page read from line N starts on a whole line; one read from a byte offset may start inside a line.
    const offset = result.offset ?? args?.offset ?? (result.startLine > 1 ? null : 0);
    return { offset, bytes: Buffer.from(result.text), startLine: result.startLine, partialLine: Boolean(result.partialLine), wholeStart: !args?.offset };
  }).sort((one, other) => (one.offset ?? -1) - (other.offset ?? -1));
  for (const page of placed) {
    const run = runs.at(-1);
    if (!run || run.offset === null || page.offset > run.offset + run.bytes.length) { runs.push(page); continue; }
    if (page.offset === run.offset) run.wholeStart ||= page.wholeStart;
    const seen = run.offset + run.bytes.length - page.offset;
    if (page.bytes.length > seen) { run.bytes = Buffer.concat([run.bytes, page.bytes.subarray(seen)]); run.partialLine = page.partialLine; }
  }
  return runs.map(run => {
    const lines = run.bytes.toString('utf8').split('\n');
    if (run.partialLine) lines.pop(); // only the start of a line, which must not match an anchor
    return { ...run, lines };
  });
}

// The line numbers at which anchor appears on one side of one path, across every observation of that path. None when it
// also appears on a line whose number is unknown, because the anchor may then name more than one line.
function lineMatches(evidence, { path, side, anchor }) {
  const found = new Set(), items = (Array.isArray(evidence) ? evidence : []).filter(item => item?.result && typeof item.result === 'object');
  const pagesOf = (tool, matches) => joinedPages(items.filter(({ tool: used, result }) => used === tool && result.path === path && typeof result.text === 'string' && matches(result)));
  let unnumbered = false;
  for (const run of pagesOf('read_file', result => (result.revision ?? 'head') === side && Number.isSafeInteger(result.startLine))) {
    run.lines.forEach((line, index) => {
      if (!sameLine(line, anchor)) return;
      if (index === 0 && !run.wholeStart) unnumbered = true; else found.add(run.startLine + index);
    });
  }
  for (const run of pagesOf('read_diff', () => true)) {
    let oldLine = 0, newLine = 0, inHunk = false, previous = '';
    run.lines.forEach((line, index) => {
      // The first line of a run that starts later in the diff may be the end of a source line that only looks like a header.
      const hunk = (index > 0 || !run.offset) && /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
      // An added or deleted file has no @@ header: its diff is ---/+++ and then every line of the file (see
      // workspaceDiffText), so a run that starts the diff counts from line 1 after those headers.
      const wholeFile = !inHunk && !run.offset && line.startsWith('+++ ') && previous.startsWith('--- ');
      previous = line;
      if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); inHunk = true; return; }
      if (wholeFile) { oldLine = 1; newLine = 1; inHunk = true; return; }
      if (line.startsWith('\\')) return;
      const sign = line[0], matches = (sign === ' ' || sign === (side === 'head' ? '+' : '-')) && sameLine(line.slice(1), anchor);
      // Before its first header, a run that starts later in the diff is inside a hunk whose line numbers are unknown.
      if (!inHunk) { if (matches && run.offset) unnumbered = true; return; }
      if (matches) found.add(side === 'head' ? newLine : oldLine);
      if (sign === ' ' || sign === '-') oldLine++;
      if (sign === ' ' || sign === '+') newLine++;
    });
  }
  for (const { tool, result } of items) {
    if (tool !== 'search' || !Array.isArray(result.matches)) continue;
    for (const match of result.matches) {
      if (match?.path === path && (match.revision ?? 'head') === side && !match.truncated && typeof match.text === 'string' && Number.isSafeInteger(match.line) && sameLine(match.text, anchor)) found.add(match.line);
    }
  }
  return unnumbered ? new Set() : found;
}

/** The line an anchor names, or null when the observations do not pin it to exactly one line. */
export function locateLine(evidence, pointer) {
  const anchor = trimmed(pointer?.anchor);
  if (!anchor || !pointer?.path) return null;
  const found = lineMatches(evidence, { path: pointer.path, side: SIDES.includes(pointer.side) ? pointer.side : 'head', anchor });
  return found.size === 1 ? [...found][0] : null;
}

/** The presentation of a question, with line numbers resolved from evidence, or null for an older prompt-only question. */
export function questionView(question, evidence) {
  if (!question || typeof question.question !== 'string' || !question.question.trim()) return null;
  return {
    question: question.question.trim(),
    situation: (Array.isArray(question.situation) ? question.situation : []).map(trimmed).filter(Boolean),
    figure: typeof question.figure === 'string' ? question.figure.replace(/\s+$/u, '').replace(/^\n+/u, '') : '',
    code: (Array.isArray(question.code) ? question.code : []).map(pointer => ({
      path: pointer.path, side: SIDES.includes(pointer.side) ? pointer.side : 'head',
      line: locateLine(evidence, pointer), anchor: trimmed(pointer.anchor), note: trimmed(pointer.note),
    })),
  };
}

/** Where a pointer leads, as path:line, with the side named when it is the code before the change. */
export function pointerLabel(pointer) {
  return `${pointer.path}${pointer.line ? `:${pointer.line}` : ''}${pointer.side === 'base' ? ' (before your change)' : ''}`;
}

/** The plain-text form of a view, for surfaces that show one block of text. */
export function viewText(view) {
  const parts = [view.question];
  if (view.situation.length) parts.push(view.situation.map(fact => `- ${fact}`).join('\n'));
  if (view.figure) parts.push(view.figure);
  if (view.code.length) parts.push(['Read:', ...view.code.map(pointer => `- ${pointerLabel(pointer)}${pointer.note ? ` — ${pointer.note}` : ''}`)].join('\n'));
  return parts.join('\n\n');
}

/** The stored prompt of a new question: its view without evidence, so pointers carry no line numbers yet. */
export function composePrompt(question) {
  return viewText(questionView(question, []));
}
