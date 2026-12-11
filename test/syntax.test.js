import test from 'node:test';
import assert from 'node:assert/strict';
import { syntaxHighlighter } from '../src/syntax.js';

const { languageOf, highlightLine, guessState, MAX_LINE, TOKEN_TYPES } = syntaxHighlighter();
const joined = tokens => tokens.map(([, text]) => text).join('');
const typed = tokens => tokens.filter(([type]) => type);
const colors = (line, lang, state) => typed(highlightLine(line, lang, state).tokens);
const LANGUAGES = ['js', 'jsonc', 'py', 'sh', 'docker', 'go', 'rs', 'c', 'java', 'swift', 'php', 'rb', 'lua', 'sql', 'css', 'json', 'yaml', 'toml', 'md', 'html'];

test('languages come from the file name, unknown files stay plain', () => {
  assert.equal(languageOf('src/browser-page.js'), 'js');
  assert.equal(languageOf('a/b/Component.TSX'), 'js');
  assert.equal(languageOf('tool.py'), 'py');
  assert.equal(languageOf('Dockerfile'), 'docker');
  assert.equal(languageOf('.sphinxconfig'), 'json');
  assert.equal(languageOf('README.md'), 'md');
  assert.equal(languageOf('icon.svg'), 'html');
  assert.equal(languageOf('notes.txt'), null);
  assert.equal(languageOf('.js'), null, 'a dotfile named .js has no extension');
  assert.equal(languageOf('constructor'), null, 'names are not looked up on Object.prototype');
  assert.equal(languageOf('x.__proto__'), null);
  assert.deepEqual(highlightLine('const a = 1', null).tokens, [['', 'const a = 1']]);
  assert.deepEqual(highlightLine('const a = 1', 'toString').tokens, [['', 'const a = 1']]);
});

test('JavaScript and TypeScript: definitions, calls, types, keys, regexes, templates, JSX', () => {
  assert.deepEqual(colors('export async function load(id: string): Promise<Review> {', 'js'),
    [['kw', 'export'], ['kw', 'async'], ['kw', 'function'], ['fn', 'load'], ['type', 'string'], ['type', 'Promise'], ['type', 'Review']]);
  assert.deepEqual(colors('class Cache extends Map { static MAX = 5 }', 'js'), [['kw', 'class'], ['type', 'Cache'], ['kw', 'extends'], ['type', 'Map'], ['kw', 'static'], ['lit', 'MAX'], ['num', '5']]);
  assert.deepEqual(colors('  count: items.length, // doubled', 'js'), [['prop', 'count'], ['com', '// doubled']]);
  assert.deepEqual(colors('a ? b : c', 'js'), [], 'only a key at the start of a line is a key');
  assert.deepEqual(colors('options.default = x.new(1)', 'js'), [['fn', 'new'], ['num', '1']], 'property names are not keywords');
  assert.deepEqual(colors('if (!/^[a-f/]+$/i.test(id)) return n / 2 / 3', 'js'), [['kw', 'if'], ['re', '/^[a-f/]+$/i'], ['fn', 'test'], ['kw', 'return'], ['num', '2'], ['num', '3']]);
  assert.deepEqual(colors('const url = `${base}/x/${f(`in ${y}`)}?q=1`;', 'js'),
    [['kw', 'const'], ['str', '`'], ['esc', '${'], ['esc', '}'], ['str', '/x/'], ['esc', '${'], ['fn', 'f'], ['str', '`in '], ['esc', '${'], ['esc', '}'], ['str', '`'], ['esc', '}'], ['str', '?q=1`']]);
  assert.deepEqual(colors('return <Panel title="x" open={true} />;', 'js'), [['kw', 'return'], ['tag', 'Panel'], ['attr', 'title'], ['str', '"x"'], ['attr', 'open'], ['lit', 'true']]);
  assert.deepEqual(colors('@Component({ selector: "x" })', 'js'), [['meta', '@Component'], ['str', '"x"']]);
  assert.deepEqual(colors('"a\\n\\"b"', 'js'), [['str', '"a'], ['esc', '\\n\\"'], ['str', 'b"']]);
  assert.deepEqual(colors('const of = 12; const result = of / 2 / 3;', 'js'), [['kw', 'const'], ['num', '12'], ['kw', 'const'], ['num', '2'], ['num', '3']], 'a contextual keyword used as a name divides');
  assert.deepEqual(colors('for (const x of /a/g.exec(s)) type = x as Id', 'js'), [['kw', 'for'], ['kw', 'const'], ['kw', 'of'], ['re', '/a/g'], ['fn', 'exec'], ['kw', 'as'], ['type', 'Id']], 'after an operand it is still a keyword');
  assert.deepEqual(colors('return /x/ ; type Id = string', 'js'), [['kw', 'return'], ['re', '/x/'], ['kw', 'type'], ['type', 'Id'], ['type', 'string']]);
});

test('other languages: Python, shell, Dockerfile, Go, Rust, C, CSS, SQL', () => {
  assert.deepEqual(colors('@dataclass(frozen=True)', 'py'), [['meta', '@dataclass'], ['lit', 'True']]);
  assert.deepEqual(colors('    def summary(self) -> str:', 'py'), [['kw', 'def'], ['fn', 'summary'], ['kw', 'self'], ['type', 'str']]);
  assert.deepEqual(colors('x = {"k": f"{v}\\n", "r": r"C:\\t"}', 'py'), [['prop', '"k"'], ['str', 'f"{v}'], ['esc', '\\n'], ['str', '"'], ['prop', '"r"'], ['str', 'r"C:\\t"']]);
  assert.deepEqual(colors('VERSION=$(node -p "$HOME/${USER}") # note', 'sh'), [['var', 'VERSION'], ['fn', 'node'], ['str', '"'], ['var', '$HOME'], ['str', '/'], ['var', '${USER}'], ['str', '"'], ['com', '# note']]);
  assert.deepEqual(colors("if [ -z '$X' ]; then echo $# | tail -1; fi", 'sh'), [['kw', 'if'], ['str', "'$X'"], ['kw', 'then'], ['fn', 'echo'], ['var', '$#'], ['fn', 'tail'], ['num', '1'], ['kw', 'fi']]);
  assert.deepEqual(colors('RUN npm ci --omit=dev', 'docker'), [['kw', 'RUN'], ['fn', 'npm']]);
  assert.deepEqual(colors('func (s *Server) Serve(addr string) error {', 'go'), [['kw', 'func'], ['type', 'Server'], ['fn', 'Serve'], ['type', 'string'], ['type', 'error']]);
  assert.deepEqual(colors('#[derive(Debug)] let v: Vec<u8> = vec![1];', 'rs'), [['meta', '#[derive(Debug)]'], ['kw', 'let'], ['type', 'Vec'], ['type', 'u8'], ['fn', 'vec!'], ['num', '1']]);
  assert.deepEqual(colors('#include <stdio.h>', 'c'), [['meta', '#include'], ['str', '<stdio.h>']]);
  assert.deepEqual(colors('#main > a:hover, .x {', 'css'), [['fn', '#main'], ['tag', 'a'], ['kw', ':hover'], ['fn', '.x']]);
  assert.deepEqual(colors('  color: rgb(1 2 3 / 80%) !important; --gap: #fff;', 'css'), [['prop', 'color'], ['fn', 'rgb'], ['num', '1'], ['num', '2'], ['num', '3'], ['num', '80%'], ['kw', '!important'], ['prop', '--gap'], ['num', '#fff']]);
  assert.deepEqual(colors('@media (max-width: 600px) {', 'css'), [['kw', '@media'], ['prop', 'max-width'], ['num', '600px']]);
  assert.deepEqual(colors('SELECT id FROM users WHERE name = \'x\' -- why', 'sql'), [['kw', 'SELECT'], ['kw', 'FROM'], ['kw', 'WHERE'], ['str', "'x'"], ['com', '-- why']]);
});

test('data files: JSON, YAML and TOML keys stand apart from values', () => {
  assert.deepEqual(colors('  "version": "0.1.31", "n": 2, "ok": true', 'json'), [['prop', '"version"'], ['str', '"0.1.31"'], ['prop', '"n"'], ['num', '2'], ['prop', '"ok"'], ['lit', 'true']]);
  assert.deepEqual(colors('      - uses: actions/checkout@v4 # pin', 'yaml'), [['prop', 'uses'], ['com', '# pin']]);
  assert.deepEqual(colors('  NODE_OPTIONS: "--max=4096"', 'yaml'), [['prop', 'NODE_OPTIONS'], ['str', '"--max=4096"']]);
  assert.deepEqual(colors('url: http://x/#frag', 'yaml'), [['prop', 'url']], 'a # inside a value is not a comment');
  assert.deepEqual(colors('[tool.sphinx]', 'toml'), [['type', '[tool.sphinx]']]);
  assert.deepEqual(colors('level = "standard" # default', 'toml'), [['prop', 'level'], ['str', '"standard"'], ['com', '# default']]);
});

test('Markdown and HTML: structure, inline code, links, fenced code in its own language', () => {
  assert.deepEqual(colors('## Install', 'md'), [['head', '## Install']]);
  assert.deepEqual(colors('- Run `npm i` and **restart**, see [docs](https://x.y/z).', 'md'),
    [['kw', '-'], ['str', '`npm i`'], ['strong', '**restart**'], ['attr', 'docs'], ['com', '(https://x.y/z)']]);
  let r = highlightLine('```js', 'md');
  assert.equal(r.state, 'fence:`3:js|');
  r = highlightLine('const a = `x', 'md', r.state);
  assert.deepEqual(typed(r.tokens), [['kw', 'const'], ['str', '`x']]);
  r = highlightLine('y` // done', 'md', r.state);
  assert.deepEqual(typed(r.tokens), [['str', 'y`'], ['com', '// done']], 'the fenced language keeps its own multi-line state');
  assert.deepEqual(typed(highlightLine('```', 'md', r.state).tokens), [['com', '```']]);
  assert.equal(highlightLine('```', 'md', r.state).state, '');
  assert.equal(highlightLine('```md', 'md').state, 'fence:`3:|', 'a Markdown fence inside Markdown stays plain');
  r = highlightLine('````text', 'md');
  for (const line of ['```', '~~~~', '````x']) {
    r = highlightLine(line, 'md', r.state);
    assert.equal(r.state, 'fence:`4:|', `${line} does not close a four-backtick fence`);
  }
  assert.equal(highlightLine('  `````  ', 'md', r.state).state, '', 'a longer run of the same character closes it');
  assert.equal(highlightLine('```', 'md', highlightLine('~~~', 'md').state).state, 'fence:~3:|', 'backticks do not close a tilde fence');
  assert.deepEqual(colors('<a href="x" data-id=\'1\'>Tom &amp; Jerry</a>', 'html'), [['tag', 'a'], ['attr', 'href'], ['str', '"x"'], ['attr', 'data-id'], ['str', "'1'"], ['esc', '&amp;'], ['tag', 'a']]);
  r = highlightLine('<div class="x"', 'html');
  assert.equal(r.state, 'tag');
  assert.deepEqual(typed(highlightLine('  id="y">text', 'html', r.state).tokens), [['attr', 'id'], ['str', '"y"']]);
  r = highlightLine('<div title="first', 'html');
  assert.equal(r.state, 'tag"');
  r = highlightLine('second > third">ok', 'html', r.state);
  assert.deepEqual(typed(r.tokens), [['str', 'second > third"']], 'a > inside a multi-line attribute value does not end the tag');
  assert.equal(r.state, '');
  let state = '';
  const html = ['<script type="module"', '  data-x="a>b">', 'const s = "<!--";', '</SCRIPT>', '<div>ok</div>'].map(line => {
    r = highlightLine(line, 'html', state); state = r.state; return [typed(r.tokens), r.state];
  });
  assert.deepEqual(html, [
    [[['tag', 'script'], ['attr', 'type'], ['str', '"module"']], 'tag-script'],
    [[['attr', 'data-x'], ['str', '"a>b"']], 'raw-script'],
    [[], 'raw-script'],
    [[['tag', 'SCRIPT']], ''],
    [[['tag', 'div'], ['tag', 'div']], ''],
  ], 'a script body stays plain, and <!-- inside it opens no comment');
  assert.deepEqual(colors('<style>a { b: c }</style><!-- x -->', 'html'), [['tag', 'style'], ['tag', 'style'], ['com', '<!-- x -->']]);
  assert.equal(highlightLine('<script src="x" />', 'html').state, '', 'a self-closed script has no body');
});

test('block comments, multi-line strings and templates carry their state to the next line', () => {
  let r = highlightLine('let a = 1; /* starts', 'js');
  assert.equal(r.state, 'block');
  r = highlightLine('ends */ return a', 'js', r.state);
  assert.deepEqual(typed(r.tokens), [['com', 'ends */'], ['kw', 'return']]);
  r = highlightLine('const t = `first ${x}', 'js');
  assert.equal(r.state, 'tpl:t');
  r = highlightLine('second ${f({', 'js', r.state);
  assert.equal(r.state, 'tpl:t.c1');
  r = highlightLine('})} third` + 1', 'js', r.state);
  assert.deepEqual(typed(r.tokens), [['esc', '}'], ['str', ' third`'], ['num', '1']]);
  assert.equal(r.state, '');
  r = highlightLine('const s = `a ${ /* note', 'js');
  assert.equal(r.state, 'block;t.c0');
  r = highlightLine('*/ 1} b`;', 'js', r.state);
  assert.deepEqual(typed(r.tokens), [['com', '*/'], ['num', '1'], ['esc', '}'], ['str', ' b`']], 'a comment inside ${…} closes back into the template');
  assert.equal(r.state, '');
  r = highlightLine('def f():  """Doc', 'py');
  assert.equal(r.state, 'str:"""');
  assert.deepEqual(colors('still doc """ + 2', 'py', r.state), [['str', 'still doc """'], ['num', '2']]);
  assert.equal(highlightLine('x = "unterminated', 'js').state, '', 'a plain quote never spans lines');
  r = highlightLine('printf \'%s\\n\' "first', 'sh');
  assert.equal(r.state, 'str:"', 'a shell quote does');
  r = highlightLine('# still $HOME \\"quoted', 'sh', r.state);
  assert.deepEqual(typed(r.tokens), [['str', '# still '], ['var', '$HOME'], ['str', ' '], ['esc', '\\"'], ['str', 'quoted']]);
  r = highlightLine('last" # done', 'sh', r.state);
  assert.deepEqual(typed(r.tokens), [['str', 'last"'], ['com', '# done']]);
  assert.equal(r.state, '');
  r = highlightLine("echo 'a\\", 'sh');
  assert.deepEqual(typed(highlightLine("$b' # c", 'sh', r.state).tokens), [['str', "$b'"], ['com', '# c']], 'single quotes stay raw on the next line');
  assert.equal(guessState(' * @param id the review', 'js'), 'block');
  assert.equal(guessState(' */', 'js'), 'block');
  assert.equal(guessState('* {', 'css'), '', 'a universal selector is not a comment');
  assert.equal(guessState('  * 2', 'js'), '');
  assert.equal(guessState(' * text', 'py'), '', 'only languages with block comments guess');
});

// Deterministic pseudo-random lines built from the characters every scanner treats specially.
function* fuzzLines(count) {
  const alphabet = ['`', '${', '}', '{', '"', "'", '"""', '\\', '/', '*', '/*', '*/', '//', '#', '<', '>', '</', '<!--', '-->', '[', ']', '(', ')', '$', '$(', '@', '!', '-', ':', '=', ' ', 'a', 'Z', '1', '.', '**', '```', '&', ';', '|', '\u2028', '\u0000', 'é', 'return', 'class'];
  let seed = 42;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < count; i++) {
    let line = '';
    const parts = 1 + Math.floor(random() * 40);
    for (let j = 0; j < parts; j++) line += alphabet[Math.floor(random() * alphabet.length)];
    yield line;
  }
}

test('any input comes back as the same text, split only into known token types', () => {
  const allowed = new Set(['', ...TOKEN_TYPES]);
  for (const lang of LANGUAGES) {
    let state = '';
    for (const line of fuzzLines(400)) {
      const result = highlightLine(line, lang, state);
      assert.equal(joined(result.tokens), line, `${lang}: ${JSON.stringify(line)}`);
      for (const [type, text] of result.tokens) {
        assert.ok(allowed.has(type), `${lang} produced type ${type}`);
        assert.ok(typeof text === 'string' && text.length > 0);
      }
      assert.equal(typeof result.state, 'string');
      assert.ok(result.state.length < 200, `${lang} state stays small: ${result.state}`);
      state = result.state;
    }
  }
  for (const line of ['</script><img src=x onerror=alert(1)>', '"</script><script>steal()</script>"', '<!-- --><script>x</script>'])
    for (const lang of LANGUAGES) assert.equal(joined(highlightLine(line, lang).tokens), line);
  assert.deepEqual(highlightLine('x', 'js', { evil: true }).tokens, [['', 'x']], 'a non-string state is ignored');
});

test('pathological input stays linear and long lines stay plain', () => {
  const long = 'a'.repeat(MAX_LINE + 1);
  assert.deepEqual(highlightLine(long, 'js').tokens, [['', long]]);
  assert.equal(highlightLine(long, 'js', 'block').state, 'block', 'a long line inside a comment leaves it open');
  assert.equal(highlightLine(long + '*/', 'js', 'block').state, '', 'a long line can close a comment');
  assert.equal(highlightLine(long + '/*', 'js').state, 'block', 'or open one');
  assert.equal(highlightLine(long + '<!--', 'md').state, 'html-com');
  assert.equal(highlightLine(long + '-->', 'md', 'html-com').state, '');
  assert.equal(highlightLine(long, 'md', 'fence:`3:js|block').state, 'fence:`3:js|block', 'a long line inside a fence keeps its inner state');
  // Distinct, shrinking backtick runs before a long tail: a per-run search would rescan the tail each time.
  let runs = 'x '; for (let k = 500; k > 0; k--) runs += '`'.repeat(k) + ' a ';
  const hostile = runs + 'b'.repeat(500000);
  const began = performance.now();
  assert.equal(highlightLine(hostile, 'md').state, '');
  assert.ok(performance.now() - began < 100, 'a long Markdown line is scanned for state in linear time');
  const near = text => text.repeat(Math.floor((MAX_LINE - 1) / text.length));
  const lines = ['"\\', '/*', '`${', '${', '1.', '\\', "'''", '/[', '(/', '<a', '[', '[](', '*a', '**', '`', '<!--', '$(', '${#', '#[', '@a', 'x:', '- ', '&a'].map(near);
  for (const line of lines) assert.ok(line.length < MAX_LINE);
  const started = performance.now();
  for (const lang of LANGUAGES) for (const line of lines) for (const state of ['', 'block', 'block;t.c0', 'tpl:t', 'fence:`3:js|', 'tag', 'tag-script"', 'raw-style', 'html-com']) highlightLine(line, lang, state);
  const elapsed = performance.now() - started;
  // About 2,800 near-limit lines (~5.5 MB). A scanner that backtracks or repeats a failed
  // search would take seconds to minutes here.
  assert.ok(elapsed < 3000, `took ${Math.round(elapsed)} ms`);
});

test('the source is self-contained so the page can embed it', () => {
  const embedded = new Function(`return (${syntaxHighlighter.toString()})();`)();
  assert.deepEqual(embedded.highlightLine('if (x) return f(1)', 'js'), highlightLine('if (x) return f(1)', 'js'));
  assert.doesNotMatch(syntaxHighlighter.toString(), /<\/script/i);
});
