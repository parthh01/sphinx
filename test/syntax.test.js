import test from 'node:test';
import assert from 'node:assert/strict';
import { syntaxHighlighter } from '../src/syntax.js';

const { languageOf, highlightLine, MAX_LINE } = syntaxHighlighter();
const joined = tokens => tokens.map(([, text]) => text).join('');
const typed = tokens => tokens.filter(([type]) => type);

test('languages come from the file name, unknown files stay plain', () => {
  assert.equal(languageOf('src/browser-page.js'), 'js');
  assert.equal(languageOf('a/b/Component.TSX'), 'js');
  assert.equal(languageOf('tool.py'), 'py');
  assert.equal(languageOf('Dockerfile'), 'sh');
  assert.equal(languageOf('.sphinxconfig'), 'json');
  assert.equal(languageOf('README.md'), null);
  assert.equal(languageOf('Makefile.am'), null);
  assert.equal(languageOf('.js'), null, 'a dotfile named .js has no extension');
  assert.equal(languageOf('constructor'), null, 'names are not looked up on Object.prototype');
  assert.equal(languageOf('x.__proto__'), null);
  assert.deepEqual(highlightLine('const a = 1', null).tokens, [['', 'const a = 1']]);
});

test('keywords, strings, comments, numbers and literals are typed; the tokens rebuild the line exactly', () => {
  const line = 'const answer = await load("a // b", 42) ?? null; // why';
  const { tokens, state } = highlightLine(line, 'js');
  assert.equal(joined(tokens), line);
  assert.equal(state, '');
  assert.deepEqual(typed(tokens), [['kw', 'const'], ['kw', 'await'], ['str', '"a // b"'], ['num', '42'], ['lit', 'null'], ['com', '// why']]);
  assert.deepEqual(typed(highlightLine('options.default = x.new', 'js').tokens), [], 'property names are not keywords');
  assert.deepEqual(typed(highlightLine('name2 = v1 + x_3', 'py').tokens), [], 'digits inside names are not numbers');
  assert.deepEqual(typed(highlightLine("s = 'it\\'s' # note", 'py').tokens), [['str', "'it\\'s'"], ['com', '# note']]);
  assert.deepEqual(typed(highlightLine('echo $# "${#list[@]}" # count', 'sh').tokens), [['str', '"${#list[@]}"'], ['com', '# count']], 'a shell # opens a comment only after whitespace');
});

test('block comments and multi-line strings carry their state to the next line', () => {
  let r = highlightLine('let a = 1; /* starts', 'js');
  assert.equal(r.state, 'block');
  r = highlightLine('still a comment', 'js', r.state);
  assert.deepEqual(r.tokens, [['com', 'still a comment']]);
  r = highlightLine('ends */ return a', 'js', r.state);
  assert.deepEqual(r.tokens, [['com', 'ends */'], ['', ' '], ['kw', 'return'], ['', ' a']]);
  assert.equal(r.state, '');
  r = highlightLine('const t = `first ${x}', 'js');
  assert.equal(r.state, '`');
  r = highlightLine('second` + 1', 'js', r.state);
  assert.deepEqual(typed(r.tokens), [['str', 'second`'], ['num', '1']]);
  r = highlightLine('def f():  """Doc', 'py');
  assert.equal(r.state, '"""');
  r = highlightLine('still doc """ + 2', 'py', r.state);
  assert.deepEqual(typed(r.tokens), [['str', 'still doc """'], ['num', '2']]);
  assert.equal(highlightLine('x = "unterminated', 'js').state, '', 'a plain quote never spans lines');
});

test('hostile text is returned as text tokens, unchanged', () => {
  for (const line of ['</script><img src=x onerror=alert(1)>', '"</script><script>steal()</script>"', '/* <!-- */ `${"<b>"}`', '  \u0000\\']) {
    for (const lang of ['js', 'py', 'sh', 'json', 'css']) {
      const { tokens } = highlightLine(line, lang);
      assert.equal(joined(tokens), line);
      assert.ok(tokens.every(([type, text]) => ['', 'kw', 'str', 'com', 'num', 'lit'].includes(type) && typeof text === 'string'));
    }
  }
});

test('pathological input stays linear and long lines stay plain', () => {
  const long = 'a'.repeat(MAX_LINE + 1);
  assert.deepEqual(highlightLine(long, 'js').tokens, [['', long]]);
  const lines = ['"\\'.repeat(999), '/*'.repeat(999), '`${'.repeat(666), '1.'.repeat(999), '\\'.repeat(1999), "'''".repeat(666), 'x'.repeat(1999)];
  const started = performance.now();
  for (let round = 0; round < 50; round++) for (const line of lines) for (const lang of ['js', 'py', 'sh', 'rs']) highlightLine(line, lang, round % 2 ? 'block' : '');
  // 1,400 near-limit lines (~2.7 MB): a backtracking scanner would take seconds or hang.
  assert.ok(performance.now() - started < 1500, `took ${Math.round(performance.now() - started)} ms`);
});

test('the source is self-contained so the page can embed it', () => {
  const embedded = new Function(`return (${syntaxHighlighter.toString()})();`)();
  assert.deepEqual(embedded.highlightLine('if (x) return 1', 'js'), highlightLine('if (x) return 1', 'js'));
  assert.doesNotMatch(syntaxHighlighter.toString(), /<\/script/i);
});
