/**
 * Syntax colors for the questionnaire's diff view.
 *
 * The page embeds this function's source text, so it must stay self-contained:
 * no imports, no references to module scope. It returns tokens, never markup;
 * the page renders each token as a text node or a span built with textContent.
 *
 * The scanner walks each line once, character by character, without regular
 * expressions, so hostile input cannot make it backtrack. Lines longer than
 * MAX_LINE are left plain.
 */
export function syntaxHighlighter() {
  const MAX_LINE = 2000;
  const words = list => new Set(list.split(' '));
  const NONE = new Set();
  const LITERALS = words('true false null undefined NaN Infinity None True False nil');
  const KEYWORDS = {
    js: words('abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield'),
    py: words('and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return self try while with yield'),
    sh: words('break case continue do done elif else esac exit export fi for function if in local readonly return set shift then unset until while'),
    go: words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'),
    rs: words('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'),
    c: words('auto bool break case catch char class const continue default delete do double else enum extern float for goto if inline int long namespace new private protected public register return short signed sizeof static struct switch template this throw try typedef typename union unsigned using virtual void volatile while'),
    java: words('abstract boolean break byte case catch char class const continue data default do double else enum extends final finally float for fun if implements import instanceof int interface long native new object override package private protected public return sealed short static super switch synchronized this throw throws try val var void volatile when while'),
    rb: words('alias and begin break case class def do else elsif end ensure for if in module next not or redo require rescue retry return self super then unless until when while yield'),
  };
  // line: line-comment opener; hashAfterSpace: # opens a comment only at line start or after whitespace;
  // block: /* */ comments; quotes: string delimiters; multi: delimiters whose strings span lines; triple: Python triple quotes.
  const LANGS = {
    js: { kw: KEYWORDS.js, line: '//', block: true, quotes: '\'"`', multi: '`' },
    py: { kw: KEYWORDS.py, line: '#', quotes: '\'"', triple: true },
    sh: { kw: KEYWORDS.sh, line: '#', hashAfterSpace: true, quotes: '\'"' },
    go: { kw: KEYWORDS.go, line: '//', block: true, quotes: '"\'`', multi: '`' },
    rs: { kw: KEYWORDS.rs, line: '//', block: true, quotes: '"' },
    c: { kw: KEYWORDS.c, line: '//', block: true, quotes: '"\'' },
    java: { kw: KEYWORDS.java, line: '//', block: true, quotes: '"\'' },
    rb: { kw: KEYWORDS.rb, line: '#', quotes: '\'"' },
    css: { kw: NONE, block: true, quotes: '\'"' },
    json: { kw: NONE, quotes: '"' },
    yaml: { kw: NONE, line: '#', hashAfterSpace: true, quotes: '\'"' },
  };
  const EXTENSIONS = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js',
    py: 'py', pyi: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', go: 'go', rs: 'rs',
    c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', cs: 'java', java: 'java', kt: 'java', kts: 'java', scala: 'java',
    rb: 'rb', css: 'css', scss: 'css', less: 'css', json: 'json', jsonc: 'js', yaml: 'yaml', yml: 'yaml', toml: 'yaml',
  };
  const NAMES = { dockerfile: 'sh', makefile: 'sh', gemfile: 'rb', rakefile: 'rb', '.sphinxconfig': 'json', '.bashrc': 'sh', '.zshrc': 'sh' };

  function languageOf(path) {
    const name = String(path ?? '').split('/').pop().toLowerCase();
    if (Object.hasOwn(NAMES, name)) return NAMES[name];
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1) : '';
    return Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext] : null;
  }

  const isWordStart = code => (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
  const isDigit = code => code >= 48 && code <= 57;
  const isWord = code => isWordStart(code) || isDigit(code);
  const isSpace = code => code === 32 || code === 9;

  // Highlights one line. state carries what a previous line left open: '' (nothing),
  // 'block' (a /* comment), or a multi-line string's delimiter (` or """ or ''').
  // Returns { tokens: [[type, text], ...], state }; type '' is plain text. The tokens
  // always join back to exactly the input line.
  function highlightLine(text, lang, state = '') {
    const value = String(text ?? '');
    const spec = Object.hasOwn(LANGS, lang) ? LANGS[lang] : null;
    if (!spec || value.length > MAX_LINE) return { tokens: value ? [['', value]] : [], state: '' };
    const tokens = [];
    const push = (type, part) => {
      if (!part) return;
      const last = tokens[tokens.length - 1];
      if (last && last[0] === type) last[1] += part; else tokens.push([type, part]);
    };
    let i = 0, open = state;
    // Finish what the previous line left open.
    if (open === 'block') {
      const end = value.indexOf('*/');
      if (end < 0) { push('com', value); return { tokens, state: 'block' }; }
      push('com', value.slice(0, end + 2)); i = end + 2; open = '';
    } else if (open) {
      const end = closeOf(value, 0, open);
      if (end < 0) { push('str', value); return { tokens, state: open }; }
      push('str', value.slice(0, end)); i = end; open = '';
    }
    while (i < value.length) {
      const code = value.charCodeAt(i), ch = value[i];
      if (spec.line && value.startsWith(spec.line, i) && (!spec.hashAfterSpace || i === 0 || isSpace(value.charCodeAt(i - 1)))) {
        push('com', value.slice(i)); break;
      }
      if (spec.block && value.startsWith('/*', i)) {
        const end = value.indexOf('*/', i + 2);
        if (end < 0) { push('com', value.slice(i)); open = 'block'; break; }
        push('com', value.slice(i, end + 2)); i = end + 2; continue;
      }
      if (spec.quotes.includes(ch)) {
        const delimiter = spec.triple && value.startsWith(ch + ch + ch, i) ? ch + ch + ch : ch;
        const end = closeOf(value, i + delimiter.length, delimiter);
        if (end < 0) {
          push('str', value.slice(i));
          if (delimiter.length === 3 || (spec.multi && spec.multi.includes(ch))) open = delimiter;
          break;
        }
        push('str', value.slice(i, end)); i = end; continue;
      }
      if (isDigit(code) && (i === 0 || !isWord(value.charCodeAt(i - 1)))) {
        let end = i + 1;
        while (end < value.length && (isWord(value.charCodeAt(end)) || (value[end] === '.' && isDigit(value.charCodeAt(end + 1))))) end++;
        push('num', value.slice(i, end)); i = end; continue;
      }
      if (isWordStart(code)) {
        let end = i + 1;
        while (end < value.length && isWord(value.charCodeAt(end))) end++;
        const word = value.slice(i, end);
        // A property access (obj.default) is a name, not a keyword.
        const member = i > 0 && value[i - 1] === '.';
        push(!member && spec.kw.has(word) ? 'kw' : !member && LITERALS.has(word) ? 'lit' : '', word); i = end; continue;
      }
      push('', ch); i++;
    }
    return { tokens, state: open };
  }

  // Index just past the closing delimiter, or -1 if the line ends first. A backslash escapes one character.
  function closeOf(value, from, delimiter) {
    for (let i = from; i < value.length; i++) {
      if (value[i] === '\\') { i++; continue; }
      if (value.startsWith(delimiter, i)) return i + delimiter.length;
    }
    return -1;
  }

  return { languageOf, highlightLine, MAX_LINE };
}
