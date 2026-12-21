// How a question is shown: the question itself first, a few short facts that set up the scenario, an optional monospace
// figure with "?" where the reader predicts, and pointers to where to start reading the code. The evaluator writes these
// fields; Sphinx composes the plain-text prompt from them, and finds each pointer's line number itself by looking its
// anchor (an exact source line) up in the review's observations, because models copy a line far more reliably than they
// count to it. A pointer whose anchor is not found, or matches several lines, is shown without a number.

export const SIDES = ['head', 'base'];

const trimmed = value => String(value ?? '').trim();
const sameLine = (source, anchor) => source.trim() === anchor;
// A page that stops inside a line (partialLine) ends with only the start of that line, which must not match an anchor.
const wholeLines = result => { const lines = result.text.split('\n'); if (result.partialLine) lines.pop(); return lines; };

// Whether a page read from a byte offset is known to begin on a whole line: another page of the same text ended right
// there, on a whole line.
const followsWholeLine = (page, pages) => pages.some(other => other?.tool === page.tool && other.result?.path === page.result.path
  && (other.result.revision ?? 'head') === (page.result.revision ?? 'head') && other.result.nextOffset === page.args.offset && !other.result.partialLine);

// The line numbers at which anchor appears on one side of one path, across every observation of that path. None when it
// also appears on a line whose number is unknown, because the anchor may then name more than one line.
function lineMatches(evidence, { path, side, anchor }) {
  const found = new Set(), pages = Array.isArray(evidence) ? evidence : [];
  let unnumbered = false;
  for (const item of pages) {
    const result = item?.result;
    if (!result || typeof result !== 'object') continue;
    if (item.tool === 'read_file' && result.path === path && (result.revision ?? 'head') === side && typeof result.text === 'string' && Number.isSafeInteger(result.startLine)) {
      // A page read from a byte offset may begin inside a line; its first line may then be only a fragment.
      const fragment = Boolean(item.args?.offset) && !followsWholeLine(item, pages);
      wholeLines(result).forEach((line, index) => {
        if (!sameLine(line, anchor)) return;
        if (index === 0 && fragment) unnumbered = true; else found.add(result.startLine + index);
      });
    } else if (item.tool === 'read_diff' && result.path === path && typeof result.text === 'string') {
      let oldLine = 0, newLine = 0, inHunk = false, previous = '';
      // An added or deleted file has no @@ header: its diff is ---/+++ and then every line of the file (see
      // workspaceDiffText), so a page that starts the diff counts from line 1 after those headers.
      const fromStart = !(result.offset ?? item.args?.offset);
      for (const line of wholeLines(result)) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
        const wholeFile = !inHunk && fromStart && line.startsWith('+++ ') && previous.startsWith('--- ');
        previous = line;
        if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); inHunk = true; continue; }
        if (wholeFile) { oldLine = 1; newLine = 1; inHunk = true; continue; }
        if (line.startsWith('\\')) continue;
        const sign = line[0], body = line.slice(1);
        if (!inHunk) {
          // A later page starts inside a hunk whose header it does not show, so its first lines have no number.
          if (!fromStart && (sign === ' ' || sign === (side === 'head' ? '+' : '-')) && sameLine(body, anchor)) unnumbered = true;
          continue;
        }
        if (sign === ' ') { if (sameLine(body, anchor)) found.add(side === 'head' ? newLine : oldLine); oldLine++; newLine++; }
        else if (sign === '+') { if (side === 'head' && sameLine(body, anchor)) found.add(newLine); newLine++; }
        else if (sign === '-') { if (side === 'base' && sameLine(body, anchor)) found.add(oldLine); oldLine++; }
      }
    } else if (item.tool === 'search' && Array.isArray(result.matches)) {
      for (const match of result.matches) {
        if (match?.path === path && (match.revision ?? 'head') === side && !match.truncated && typeof match.text === 'string' && Number.isSafeInteger(match.line) && sameLine(match.text, anchor)) found.add(match.line);
      }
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
