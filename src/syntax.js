/**
 * Syntax colors for the questionnaire's diff view.
 *
 * The page embeds this function's source text, so it must stay self-contained:
 * no imports, no references to module scope. It returns tokens, never markup;
 * the page renders each token as a text node or a span built with textContent,
 * and token types come only from TOKEN_TYPES, never from the input.
 *
 * Every scanner walks a line once, character by character, without regular
 * expressions. Lookaheads are either bounded by a small constant or, when a
 * search for a closing delimiter fails, remembered so it is never repeated on
 * that line. Lines longer than MAX_LINE are left plain, though still scanned for
 * the state they carry to the next line. Hostile input therefore
 * costs time linear in its length and cannot stall the page.
 */
export function syntaxHighlighter() {
  const MAX_LINE = 2000, MAX_DEPTH = 8, LOOKAHEAD = 64;
  const TOKEN_TYPES = Object.freeze(['kw', 'str', 'esc', 'com', 'num', 'lit', 'fn', 'type', 'prop', 'var', 're', 'meta', 'tag', 'attr', 'head', 'strong', 'em']);
  const words = list => new Set(list.split(' '));
  const NONE = new Set();
  const LITERALS = words('true false null undefined NaN Infinity None True False nil iota');
  const KW = {
    js: words('abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function if implements import in instanceof interface keyof let new of private protected public readonly return satisfies static super switch this throw try type typeof var void while with yield'),
    py: words('and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return self try while with yield'),
    sh: words('break case continue do done elif else esac exit export fi for function if in local readonly return set shift source then unset until while'),
    docker: words('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS'),
    go: words('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'),
    rs: words('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'),
    c: words('auto break case catch class const constexpr continue default delete do else enum explicit extern for friend goto if inline namespace new noexcept operator private protected public register return sizeof static struct switch template this throw try typedef typename union using virtual volatile while'),
    java: words('abstract break case catch class companion const continue data default do else enum extends final finally for fun if implements import in instanceof interface is lateinit new object open override package private protected public record return sealed static super switch synchronized this throw throws try val var void volatile when while yield'),
    swift: words('as associatedtype break case catch class continue default defer deinit do else enum extension fallthrough fileprivate for func guard if import in init inout internal is let open operator private protocol public repeat rethrows return self Self static struct subscript super switch throw throws try typealias var where while'),
    php: words('abstract and as break case catch class clone const continue declare default do echo else elseif empty enum extends final finally fn for foreach function global if implements include instanceof interface isset list match namespace new or print private protected public readonly require return static switch throw trait try unset use var while yield'),
    rb: words('alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo require rescue retry return self super then unless until when while yield'),
    lua: words('and break do else elseif end for function goto if in local not or repeat return then until while'),
    sql: words('add all alter and as asc between by case check column constraint create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right select set table then union unique update using values view when where with'),
  };
  const TYPES = {
    js: words('string number boolean bigint symbol object any unknown never void'),
    py: words('int float str bool bytes dict list set tuple object type'),
    go: words('bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any'),
    rs: words('bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize'),
    c: words('bool char double float int long short signed unsigned void size_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t'),
    java: words('boolean byte char double float int long short void'),
    sql: words('bigint boolean char date decimal double float int integer json jsonb numeric real serial smallint text time timestamp timestamptz uuid varchar'),
  };
  const DEFINES_FN = words('function def fn func fun sub');
  const DEFINES_TYPE = words('class interface struct enum trait type impl extends implements new record union protocol extension typealias object');
  const INFIX = words('as from of satisfies');
  const COMMAND_AFTER =words('then do else elif if while until time exec sudo RUN CMD ENTRYPOINT');
  const C_LIKE = { line: ['//'], block: true, quotes: '"\'' };
  const sh = { kw: KW.sh, line: ['#'], hashAfterSpace: true, quotes: '"\'', rawSingle: true, vars: 'sh', command: true, noCaps: true, multiline: true };
  const LANGS = {
    js: { ...C_LIKE, kw: KW.js, types: TYPES.js, quotes: '"\'`', template: true, regex: true, jsx: true, decorators: true, keysAtStart: true, contextual: words('abstract as async declare from keyof of readonly satisfies type') },
    jsonc: { ...C_LIKE, kw: NONE, quotes: '"', keys: true, noCaps: true },
    py: { kw: KW.py, types: TYPES.py, line: ['#'], quotes: '"\'', triple: true, prefixes: true, decorators: true, keys: true, keysAtStart: true },
    sh,
    docker: { ...sh, kw: KW.docker },
    go: { ...C_LIKE, kw: KW.go, types: TYPES.go, quotes: '"\'`', raw: '`', keysAtStart: true },
    rs: { ...C_LIKE, kw: KW.rs, types: TYPES.rs, quotes: '"', macros: true, attrs: true, keysAtStart: true },
    c: { ...C_LIKE, kw: KW.c, types: TYPES.c, preproc: true },
    java: { ...C_LIKE, kw: KW.java, types: TYPES.java, decorators: true, triple: true },
    swift: { ...C_LIKE, kw: KW.swift, decorators: true, triple: true, keysAtStart: true },
    php: { ...C_LIKE, line: ['//', '#'], kw: KW.php, vars: 'php' },
    rb: { kw: KW.rb, line: ['#'], quotes: '"\'', vars: 'rb' },
    lua: { kw: KW.lua, line: ['--'], quotes: '"\'' },
    sql: { kw: KW.sql, types: TYPES.sql, line: ['--'], block: true, quotes: '\'"', ci: true, noCaps: true },
    css: { kw: NONE, block: true, quotes: '"\'', css: true, noCaps: true },
    json: { kw: NONE, quotes: '"', keys: true, noCaps: true },
    yaml: { kw: NONE, line: ['#'], hashAfterSpace: true, quotes: '"\'', rawSingle: true, keys: true, yaml: true, noCaps: true },
    toml: { kw: NONE, line: ['#'], quotes: '"\'', triple: true, rawSingle: true, keys: true, toml: true, noCaps: true },
    md: { mode: 'md' },
    html: { mode: 'html' },
  };
  const EXTENSIONS = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', jsonc: 'jsonc', json5: 'jsonc',
    py: 'py', pyi: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', fish: 'sh', go: 'go', rs: 'rs',
    c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', m: 'c', cs: 'java', java: 'java', kt: 'java', kts: 'java', scala: 'java', dart: 'java', groovy: 'java', gradle: 'java',
    swift: 'swift', php: 'php', rb: 'rb', lua: 'lua', sql: 'sql', css: 'css', scss: 'css', less: 'css',
    json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml', md: 'md', markdown: 'md', mdx: 'md',
    html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', plist: 'html',
  };
  const NAMES = { dockerfile: 'docker', containerfile: 'docker', makefile: 'sh', gemfile: 'rb', rakefile: 'rb', '.sphinxconfig': 'json', '.bashrc': 'sh', '.zshrc': 'sh', '.profile': 'sh', '.env': 'sh' };
  // Names a Markdown fence may use for its language.
  const FENCES = { javascript: 'js', typescript: 'js', node: 'js', python: 'py', shell: 'sh', console: 'sh', bash: 'sh', zsh: 'sh', golang: 'go', rust: 'rs', 'c++': 'c', kotlin: 'java', ruby: 'rb', dockerfile: 'docker', docker: 'docker', yml: 'yaml', jsonc: 'jsonc' };

  function languageOf(path) {
    const name = String(path ?? '').split('/').pop().toLowerCase();
    if (Object.hasOwn(NAMES, name)) return NAMES[name];
    if (name.startsWith('dockerfile.') || name.endsWith('.dockerfile')) return 'docker';
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1) : '';
    return Object.hasOwn(EXTENSIONS, ext) ? EXTENSIONS[ext] : null;
  }
  function fenceLanguage(name) {
    const key = String(name).toLowerCase();
    if (Object.hasOwn(FENCES, key)) return FENCES[key];
    if (Object.hasOwn(EXTENSIONS, key)) return EXTENSIONS[key];
    return Object.hasOwn(LANGS, key) ? key : null;
  }

  const isUpper = code => code >= 65 && code <= 90;
  const isLower = code => code >= 97 && code <= 122;
  const isDigit = code => code >= 48 && code <= 57;
  const isWordStart = code => isUpper(code) || isLower(code) || code === 95 || code === 36 || code > 127;
  const isWord = code => isWordStart(code) || isDigit(code);
  const isSpace = code => code === 32 || code === 9;
  const isHex = code => isDigit(code) || (code >= 97 && code <= 102) || (code >= 65 && code <= 70);

  function tokenList() {
    const tokens = [];
    const push = (type, part) => {
      if (!part) return;
      const last = tokens[tokens.length - 1];
      if (last && last[0] === type) last[1] += part; else tokens.push([type, part]);
    };
    return { tokens, push };
  }

  // Index just past the closing delimiter, or -1 if the line ends first.
  function closeOf(value, from, delimiter, escapes) {
    for (let i = from; i < value.length; i++) {
      if (escapes && value[i] === '\\') { i++; continue; }
      if (value.startsWith(delimiter, i)) return i + delimiter.length;
    }
    return -1;
  }

  // Index past a $variable at i, or i when there is none. Braced forms look ahead a bounded distance.
  function variableEnd(value, i, limit, style) {
    const next = value[i + 1];
    if (style === 'sh' && next === '{') {
      for (let j = i + 2; j < limit && j < i + LOOKAHEAD; j++) if (value[j] === '}') return j + 1;
      return i;
    }
    if (style === 'sh' && next !== undefined && '@*#?$!-0123456789'.includes(next) && i + 1 < limit) return i + 2;
    let j = i + 1;
    while (j < limit && isWord(value.charCodeAt(j)) && value[j] !== '$') j++;
    return j > i + 1 && !isDigit(value.charCodeAt(i + 1)) ? j : i;
  }

  // A string's text, with escapes and (in shell double quotes) variables picked out.
  function emitString(value, start, end, push, escapes, shellVars) {
    let run = start;
    for (let i = start; i < end; i++) {
      const ch = value[i];
      if (escapes && ch === '\\' && i + 1 < end) {
        push('str', value.slice(run, i)); push('esc', value.slice(i, i + 2)); i++; run = i + 1; continue;
      }
      if (shellVars && ch === '$') {
        const stop = variableEnd(value, i, end, 'sh');
        if (stop > i) { push('str', value.slice(run, i)); push('var', value.slice(i, stop)); i = stop - 1; run = stop; }
      }
    }
    push('str', value.slice(run, end));
  }

  // States carried between lines are short strings made here, never taken from input:
  // '' nothing open · 'block' a /* comment · 'block;<frames>' one inside template code ·
  // 'str:<delimiter>' a multi-line string ·
  // 'tpl:<frames>' JS template literals (t = template text, c<n> = ${…} code at brace depth n) ·
  // 'html-com', 'tag[-script|-style]["|']' and 'raw-script|raw-style' in HTML ·
  // 'fence:<` or ~><length>:<lang>|<inner state>' a Markdown code block.
  const framesOf = stack => stack.map(frame => frame.k === 't' ? 't' : 'c' + Math.min(frame.d, 9)).join('.');
  const parseFrames = text => text.split('.').map(frame => frame === 't' ? { k: 't' } : { k: 'c', d: Number(frame.slice(1)) || 0 });
  function codeLine(value, spec, state, push) {
    const n = value.length;
    let i = 0, stack = [], prev = 'start', defines = '', commandPos = Boolean(spec.command), inTag = false, noRegex = false, noJsx = false;
    if (state === 'block' || state.startsWith('block;')) {
      const end = value.indexOf('*/');
      if (end < 0) { push('com', value); return state; }
      push('com', value.slice(0, end + 2)); i = end + 2;
      // A comment opened inside ${…} closes back into the template it interrupted.
      if (state !== 'block') stack = parseFrames(state.slice(6));
    } else if (state.startsWith('str:')) {
      // Only shell leaves a single ' or " open: ' is raw there, and " keeps escapes and $variables.
      const delimiter = state.slice(4), escapes = delimiter !== '`' && delimiter !== "'''" && delimiter !== "'";
      const end = closeOf(value, 0, delimiter, escapes);
      emitString(value, 0, end < 0 ? n : end, push, escapes, spec.vars === 'sh' && delimiter === '"');
      if (end < 0) return state;
      i = end; prev = 'str';
    } else if (state.startsWith('tpl:')) {
      stack = parseFrames(state.slice(4));
    }
    const first = (() => { let j = 0; while (j < n && isSpace(value.charCodeAt(j))) j++; return j; })();
    // Line-level forms: YAML and TOML keys, TOML tables, C preprocessor lines.
    if (i === 0 && !stack.length) {
      if (spec.yaml || spec.toml) {
        let j = first;
        if (spec.yaml && value[j] === '-' && (value[j + 1] === ' ' || j + 1 === n)) { push('', value.slice(0, j + 1)); i = j + 1; j = i; while (j < n && isSpace(value.charCodeAt(j))) j++; }
        if (spec.toml && value[j] === '[') {
          const end = value.lastIndexOf(']');
          if (end > j) { push('', value.slice(i, j)); push('type', value.slice(j, end + 1)); i = end + 1; }
        } else if (j < n && !'"\'#{[&*!|>%@`'.includes(value[j])) {
          let k = j;
          while (k < n && k - j < 200 && value[k] !== (spec.yaml ? ':' : '=') && value[k] !== '#' && !(spec.toml && isSpace(value.charCodeAt(k)) && value[k + 1] !== '=' && !isSpace(value.charCodeAt(k + 1)))) k++;
          const ok = spec.yaml ? value[k] === ':' && (k + 1 === n || isSpace(value.charCodeAt(k + 1))) : value[k] === '=' || (isSpace(value.charCodeAt(k)) && value[k + 1] === '=');
          if (ok && k > j) {
            let keyEnd = k; while (keyEnd > j && isSpace(value.charCodeAt(keyEnd - 1))) keyEnd--;
            push('', value.slice(i, j)); push('prop', value.slice(j, keyEnd)); i = keyEnd;
          }
        }
      }
      if (spec.preproc && value[first] === '#') {
        let k = first + 1;
        while (k < n && isSpace(value.charCodeAt(k))) k++;
        while (k < n && isWord(value.charCodeAt(k))) k++;
        push('', value.slice(0, first)); push('meta', value.slice(first, k)); i = k;
        const directive = value.slice(first + 1, k).trim();
        let j = k; while (j < n && isSpace(value.charCodeAt(j))) j++;
        if (directive === 'include' && value[j] === '<') {
          const end = value.indexOf('>', j);
          if (end > 0) { push('', value.slice(k, j)); push('str', value.slice(j, end + 1)); i = end + 1; }
        }
      }
    }
    const selectorLine = spec.css && value[first] !== '@' && (() => { let j = n - 1; while (j >= 0 && isSpace(value.charCodeAt(j))) j--; return value[j] === '{' || value[j] === ','; })();
    while (i < n) {
      const top = stack[stack.length - 1];
      if (top && top.k === 't') {
        // Template text: escapes, ${ opens code, ` closes.
        let j = i, run = i;
        for (; j < n; j++) {
          const ch = value[j];
          if (ch === '\\' && j + 1 < n) { push('str', value.slice(run, j)); push('esc', value.slice(j, j + 2)); j++; run = j + 1; continue; }
          if (ch === '`') { push('str', value.slice(run, j + 1)); stack.pop(); j++; break; }
          if (ch === '$' && value[j + 1] === '{' && stack.length < MAX_DEPTH) { push('str', value.slice(run, j)); push('esc', '${'); stack.push({ k: 'c', d: 0 }); j += 2; break; }
        }
        if (j >= n && (stack[stack.length - 1] === top)) { push('str', value.slice(run, n)); i = n; break; }
        i = j; prev = 'str'; continue;
      }
      const code = value.charCodeAt(i), ch = value[i];
      if (isSpace(code)) {
        let e = i + 1; while (e < n && isSpace(value.charCodeAt(e))) e++;
        push('', value.slice(i, e)); i = e; continue;
      }
      if (spec.line && spec.line.some(open => value.startsWith(open, i)) && (!spec.hashAfterSpace || i === 0 || isSpace(value.charCodeAt(i - 1)))) {
        push('com', value.slice(i)); i = n; break;
      }
      if (spec.block && value.startsWith('/*', i)) {
        const end = value.indexOf('*/', i + 2);
        if (end < 0) { push('com', value.slice(i)); return stack.length ? 'block;' + framesOf(stack) : 'block'; }
        push('com', value.slice(i, end + 2)); i = end + 2; continue;
      }
      if (spec.attrs && ch === '#' && (value[i + 1] === '[' || (value[i + 1] === '!' && value[i + 2] === '['))) {
        const end = value.indexOf(']', i);
        const stop = end < 0 ? n : end + 1;
        push('meta', value.slice(i, stop)); i = stop; continue;
      }
      if ((spec.decorators || spec.css) && ch === '@' && isWordStart(value.charCodeAt(i + 1))) {
        let e = i + 2;
        while (e < n && (isWord(value.charCodeAt(e)) || (value[e] === '.' && isWordStart(value.charCodeAt(e + 1))) || (spec.css && value[e] === '-'))) e++;
        push(spec.css ? 'kw' : 'meta', value.slice(i, e)); i = e; prev = 'word'; continue;
      }
      if (spec.quotes.includes(ch)) {
        if (ch === '`' && spec.template) {
          if (stack.length >= MAX_DEPTH) { push('str', value.slice(i)); i = n; break; }
          push('str', '`'); stack.push({ k: 't' }); i++; prev = 'str'; continue;
        }
        const triple = spec.triple && value.startsWith(ch + ch + ch, i);
        const delimiter = triple ? ch + ch + ch : ch;
        const escapes = !(spec.rawSingle && ch === "'") && ch !== spec.raw && !(spec.toml && delimiter === "'''");
        const end = closeOf(value, i + delimiter.length, delimiter, escapes);
        if (end < 0) {
          emitString(value, i, n, push, escapes, spec.vars === 'sh' && ch === '"');
          return triple || ch === spec.raw || spec.multiline ? 'str:' + delimiter : '';
        }
        // A string followed by a colon is a key ("name": …).
        let k = end; while (k < n && k - end < 8 && isSpace(value.charCodeAt(k))) k++;
        if (spec.keys && value[k] === ':' && value[k + 1] !== ':' && !stack.length) push('prop', value.slice(i, end));
        else emitString(value, i, end, push, escapes, spec.vars === 'sh' && ch === '"');
        i = end; prev = 'str'; continue;
      }
      if (spec.regex && ch === '/' && !noRegex && (prev === 'start' || prev === 'op' || prev === 'kw')) {
        let j = i + 1, inClass = false, end = -1;
        for (; j < n; j++) {
          const c = value[j];
          if (c === '\\') { j++; continue; }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) { end = j + 1; break; }
        }
        if (end > i + 1) {
          while (end < n && isLower(value.charCodeAt(end))) end++;
          push('re', value.slice(i, end)); i = end; prev = 'str'; continue;
        }
        noRegex = true;
      }
      if (spec.jsx && ch === '<' && !noJsx && (prev === 'start' || prev === 'op' || prev === 'kw')) {
        const slash = value[i + 1] === '/' ? 1 : 0;
        if (isWordStart(value.charCodeAt(i + 1 + slash)) || value[i + 1 + slash] === '>') {
          let e = i + 1 + slash;
          while (e < n && (isWord(value.charCodeAt(e)) || value[e] === '.' || value[e] === '-' || value[e] === ':')) e++;
          push('', value.slice(i, i + 1 + slash)); push('tag', value.slice(i + 1 + slash, e));
          i = e; inTag = true; prev = 'op'; continue;
        }
        noJsx = true;
      }
      if (spec.vars && ch === '$') {
        if (spec.vars === 'sh' && value[i + 1] === '(') { push('', '$('); i += 2; commandPos = true; prev = 'op'; continue; }
        const stop = variableEnd(value, i, n, spec.vars === 'php' ? 'php' : 'sh');
        if (stop > i) { push('var', value.slice(i, stop)); i = stop; prev = 'word'; commandPos = false; continue; }
      }
      if (spec.vars === 'rb' && ch === '@' && isWordStart(value.charCodeAt(i + 1))) {
        let e = i + 1; while (e < n && isWord(value.charCodeAt(e))) e++;
        push('var', value.slice(i, e)); i = e; prev = 'word'; continue;
      }
      if (spec.css && ch === '!' && value.startsWith('important', i + 1)) { push('kw', value.slice(i, i + 10)); i += 10; continue; }
      if (spec.css && ch === '#' && isHex(value.charCodeAt(i + 1)) && !selectorLine) {
        let e = i + 1; while (e < n && isHex(value.charCodeAt(e))) e++;
        push('num', value.slice(i, e)); i = e; continue;
      }
      if (spec.css && selectorLine && (ch === '.' || ch === '#' || ch === ':') && (isWordStart(value.charCodeAt(i + 1)) || value[i + 1] === ':' || value[i + 1] === '-')) {
        let e = i + 1; while (e < n && value[e] === ':') e++;
        while (e < n && (isWord(value.charCodeAt(e)) || value[e] === '-')) e++;
        push(ch === ':' ? 'kw' : 'fn', value.slice(i, e)); i = e; continue;
      }
      if ((isDigit(code) || (ch === '.' && isDigit(value.charCodeAt(i + 1)))) && !(i > 0 && isWord(value.charCodeAt(i - 1)))) {
        const hex = ch === '0' && (value[i + 1] === 'x' || value[i + 1] === 'X');
        let e = i + 1;
        while (e < n) {
          const c = value[e];
          if (isWord(value.charCodeAt(e)) && c !== '$') { e++; continue; }
          if (c === '.' && isDigit(value.charCodeAt(e + 1))) { e++; continue; }
          if ((c === '+' || c === '-') && !hex && (value[e - 1] === 'e' || value[e - 1] === 'E') && isDigit(value.charCodeAt(e + 1))) { e++; continue; }
          if (spec.css && c === '%') e++;
          break;
        }
        push('num', value.slice(i, e)); i = e; prev = 'num'; defines = ''; continue;
      }
      if (isWordStart(code) || (spec.css && ch === '-' && (value[i + 1] === '-' || isLower(value.charCodeAt(i + 1))) && !(i > 0 && isWord(value.charCodeAt(i - 1))))) {
        let e = i + 1;
        while (e < n && (isWord(value.charCodeAt(e)) || ((spec.css || spec.command) && value[e] === '-')) && !(spec.vars && value[e] === '$')) e++;
        if (spec.vars === 'rb' && value[e] === '?') e++;
        const word = value.slice(i, e), lower = spec.ci ? word.toLowerCase() : word;
        // Python string prefixes: f"…", rb'…'.
        if (spec.prefixes && e - i <= 2 && spec.quotes.includes(value[e] || '\0') && [...lower].every(c => 'rbfuRBFU'.includes(c))) {
          const quote = value[e], triple = value.startsWith(quote + quote + quote, e), delimiter = triple ? quote + quote + quote : quote;
          const escapes = !lower.toLowerCase().includes('r');
          const end = closeOf(value, e + delimiter.length, delimiter, escapes);
          emitString(value, i, end < 0 ? n : end, push, escapes, false);
          if (end < 0) return triple ? 'str:' + delimiter : '';
          i = end; prev = 'str'; continue;
        }
        if (spec.macros && value[e] === '!' && value[e + 1] !== '=') { push('fn', value.slice(i, e + 1)); i = e + 1; prev = 'word'; continue; }
        const member = i > 0 && (value[i - 1] === '.' || (value[i - 1] === '>' && value[i - 2] === '-'));
        let k = e; while (k < n && k - e < 8 && isSpace(value.charCodeAt(k))) k++;
        const next = value[k];
        let type = '';
        // A contextual keyword (of, type, as, …) followed by an operator is a name: in
        // `of / 2 / 3` the slashes divide, and `type = 1` assigns. An infix one right after
        // an operand stays a keyword: `x of /re/`.
        const operand = prev === 'word' || prev === 'close' || prev === 'str' || prev === 'num';
        const keyword = !member && spec.kw.has(lower) && !(spec.contextual && spec.contextual.has(lower) && next !== undefined
          && '=/)],;.?:%+->&|^!}'.includes(next) && !(operand && INFIX.has(lower)));
        if (keyword) type = 'kw';
        else if (defines) type = defines;
        else if (inTag && value[e] === '=') type = 'attr';
        else if (spec.command && commandPos) type = value[e] === '=' ? 'var' : 'fn';
        else if (spec.css && !selectorLine && next === ':' && !inTag) type = 'prop';
        else if (spec.css && selectorLine) type = 'tag';
        else if (spec.css && word.startsWith('--')) type = 'var';
        else if (spec.keysAtStart && i === first && value[e] === ':' && value[e + 1] !== ':') type = 'prop';
        else if (next === '(' || (spec.css && value[e] === '(')) type = 'fn';
        else if (!member && LITERALS.has(word)) type = 'lit';
        else if (spec.types && spec.types.has(lower)) type = 'type';
        else if (!spec.noCaps && isUpper(code)) {
          let lowerSeen = false; for (let j = i + 1; j < e; j++) if (isLower(value.charCodeAt(j))) { lowerSeen = true; break; }
          type = lowerSeen ? 'type' : e - i > 1 ? 'lit' : '';
        }
        push(type, word); i = e;
        prev = keyword && word !== 'this' && word !== 'super' && word !== 'self' ? 'kw' : 'word';
        defines = keyword && DEFINES_FN.has(lower) ? 'fn' : keyword && DEFINES_TYPE.has(lower) ? 'type' : '';
        if (spec.command) commandPos = keyword && COMMAND_AFTER.has(word);
        continue;
      }
      // Punctuation.
      if (ch === '{' && top && top.k === 'c') top.d++;
      if (ch === '}' && top && top.k === 'c') {
        if (top.d === 0) { stack.pop(); push('esc', '}'); i++; prev = 'str'; continue; }
        top.d--;
      }
      if (ch === '>' && inTag) inTag = false;
      // In shell, a new command starts after these; any other punctuation ([, -, >, …) ends command position.
      if (spec.command) commandPos = ch === '|' || ch === ';' || ch === '&' || ch === '(' || ch === '`' || ch === '{';
      if (!(ch === '*' && defines)) defines = '';
      push('', ch); i++;
      prev = ch === ')' || ch === ']' || ch === '}' ? 'close' : 'op';
    }
    if (stack.length) return 'tpl:' + framesOf(stack);
    return '';
  }

  // Markdown: block forms by line start, then inline code, emphasis, links. Fenced code uses its language.
  // quick (for lines over MAX_LINE) only works out the outgoing state, with plain linear searches.
  function markdownLine(value, state, push, depth, quick) {
    const inline = from => quick ? (value.lastIndexOf('<!--') >= from && value.indexOf('-->', value.lastIndexOf('<!--') + 4) < 0 ? 'html-com' : '') : inlineMarkdown(value, from, push);
    const n = value.length;
    let first = 0; while (first < n && isSpace(value.charCodeAt(first))) first++;
    const mark = value[first] === '`' || value[first] === '~' ? value[first] : '';
    let run = first; while (mark && run < n && value[run] === mark) run++;
    const fence = run - first >= 3;
    if (state.startsWith('fence:')) {
      // Only a run of the opener's character, at least as long, with nothing after it, closes.
      const colon = state.indexOf(':', 6), bar = state.indexOf('|'), lang = state.slice(colon + 1, bar), inner = state.slice(bar + 1);
      let rest = run; while (rest < n && isSpace(value.charCodeAt(rest))) rest++;
      if (fence && mark === state[6] && run - first >= Number(state.slice(7, colon)) && rest === n) { push('com', value); return ''; }
      if (!lang || !Object.hasOwn(LANGS, lang)) { push('str', value); return state; }
      return state.slice(0, bar + 1) + lineInto(value, lang, inner, push, depth + 1);
    }
    if (state === 'html-com') {
      const end = value.indexOf('-->');
      if (end < 0) { push('com', value); return 'html-com'; }
      push('com', value.slice(0, end + 3));
      return inline(end + 3);
    }
    if (fence) {
      let j = run; while (j < n && isSpace(value.charCodeAt(j))) j++;
      let e = j; while (e < n && !isSpace(value.charCodeAt(e)) && value[e] !== '{' && value[e] !== ',') e++;
      const lang = depth < 1 ? fenceLanguage(value.slice(j, e)) : null;
      push('com', value);
      return 'fence:' + (mark === '`' ? '`' : '~') + Math.min(run - first, 99) + ':' + (lang && LANGS[lang].mode !== 'md' ? lang : '') + '|';
    }
    if (value[first] === '#') {
      let j = first; while (j < n && value[j] === '#') j++;
      if (j - first <= 6 && (j === n || value[j] === ' ')) { push('', value.slice(0, first)); push('head', value.slice(first)); return ''; }
    }
    if (value[first] === '>') { push('com', value); return ''; }
    let i = 0;
    if ((value[first] === '-' || value[first] === '*' || value[first] === '+') && value[first + 1] === ' ') {
      push('', value.slice(0, first)); push('kw', value[first]); i = first + 1;
    } else if (isDigit(value.charCodeAt(first))) {
      let j = first; while (j < n && j - first < 9 && isDigit(value.charCodeAt(j))) j++;
      if ((value[j] === '.' || value[j] === ')') && value[j + 1] === ' ') { push('', value.slice(0, first)); push('kw', value.slice(first, j + 1)); i = j + 1; }
    }
    return inline(i);
  }
  function inlineMarkdown(value, from, push) {
    const n = value.length, found = new Map();
    // Positions only move forward, so the last answer for a closer stays valid until passed:
    // each closer is searched for at most once per occurrence, and a miss is never repeated.
    const find = (closer, at) => {
      const known = found.get(closer);
      if (known !== undefined && (known < 0 || known >= at)) return known;
      const index = value.indexOf(closer, at);
      found.set(closer, index);
      return index;
    };
    let i = from;
    while (i < n) {
      const ch = value[i];
      if (ch === '\\' && i + 1 < n) { push('esc', value.slice(i, i + 2)); i += 2; continue; }
      if (ch === '`') {
        let j = i; while (j < n && value[j] === '`') j++;
        const run = value.slice(i, j), end = find(run, j);
        if (end > 0) { push('str', value.slice(i, end + run.length)); i = end + run.length; continue; }
        push('', run); i = j; continue;
      }
      if ((ch === '*' || ch === '_') && value[i + 1] === ch && value[i + 2] && !isSpace(value.charCodeAt(i + 2))) {
        const end = find(ch + ch, i + 2);
        if (end > i + 2) { push('strong', value.slice(i, end + 2)); i = end + 2; continue; }
      }
      if (ch === '*' && value[i + 1] && !isSpace(value.charCodeAt(i + 1)) && value[i + 1] !== '*') {
        const end = find('*', i + 1);
        if (end > i + 1) { push('em', value.slice(i, end + 1)); i = end + 1; continue; }
      }
      if (ch === '[') {
        const close = find(']', i + 1);
        if (close > i && value[close + 1] === '(') {
          const end = find(')', close + 2);
          if (end > close) { push('', '['); push('attr', value.slice(i + 1, close)); push('', ']'); push('com', value.slice(close + 1, end + 1)); i = end + 1; continue; }
        }
      }
      if (ch === '<' && value.startsWith('<!--', i)) {
        const end = find('-->', i + 4);
        if (end < 0) { push('com', value.slice(i)); return 'html-com'; }
        push('com', value.slice(i, end + 3)); i = end + 3; continue;
      }
      push('', ch); i++;
    }
    return '';
  }

  // HTML, XML, SVG: tags, attributes, quoted values, comments, entities. Script and style bodies stay plain.
  // The state names the open raw-text element and attribute quote with constants, never input text.
  function htmlLine(value, state, push) {
    const n = value.length;
    let i = 0, inTag = state.startsWith('tag'), opening = '', raw = state === 'raw-script' ? 'script' : state === 'raw-style' ? 'style' : '';
    if (inTag) {
      opening = state.startsWith('tag-script') ? 'script' : state.startsWith('tag-style') ? 'style' : '';
      const quote = state.endsWith('"') ? '"' : state.endsWith("'") ? "'" : '';
      if (quote) {
        // An attribute value left open on an earlier line: a > inside it does not end the tag.
        const end = closeOf(value, 0, quote, false);
        push('str', value.slice(0, end < 0 ? n : end));
        if (end < 0) return state;
        i = end;
      }
    }
    if (state === 'html-com') {
      const end = value.indexOf('-->');
      if (end < 0) { push('com', value); return 'html-com'; }
      push('com', value.slice(0, end + 3)); i = end + 3;
    }
    while (i < n) {
      const ch = value[i];
      if (raw) {
        // A script or style body is plain up to its closing tag; <!-- inside it is not a comment.
        let end = i;
        for (; end < n; end++) {
          if (value[end] !== '<' || value[end + 1] !== '/') continue;
          let k = 0; while (k < raw.length && (value[end + 2 + k] || '').toLowerCase() === raw[k]) k++;
          if (k === raw.length && !isWord(value.charCodeAt(end + 2 + k))) break;
        }
        push('', value.slice(i, end)); i = end;
        if (end >= n) return 'raw-' + raw;
        raw = ''; continue;
      }
      if (!inTag) {
        if (value.startsWith('<!--', i)) {
          const end = value.indexOf('-->', i + 4);
          if (end < 0) { push('com', value.slice(i)); return 'html-com'; }
          push('com', value.slice(i, end + 3)); i = end + 3; continue;
        }
        if (ch === '<' && (isWordStart(value.charCodeAt(i + 1)) || value[i + 1] === '/' || value[i + 1] === '!' || value[i + 1] === '?')) {
          let j = i + 1; while (j < n && (value[j] === '/' || value[j] === '!' || value[j] === '?')) j++;
          let e = j; while (e < n && (isWord(value.charCodeAt(e)) || value[e] === '-' || value[e] === ':' || value[e] === '.')) e++;
          const name = j === i + 1 ? value.slice(j, e).toLowerCase() : '';
          opening = name === 'script' ? 'script' : name === 'style' ? 'style' : '';
          push('', value.slice(i, j)); push('tag', value.slice(j, e)); i = e; inTag = true; continue;
        }
        if (ch === '&') {
          let e = i + 1; while (e < n && e - i < 12 && (isWord(value.charCodeAt(e)) || value[e] === '#')) e++;
          if (value[e] === ';' && e > i + 1) { push('esc', value.slice(i, e + 1)); i = e + 1; continue; }
        }
        push('', ch); i++; continue;
      }
      if (ch === '>' || (ch === '/' && value[i + 1] === '>') || (ch === '?' && value[i + 1] === '>')) {
        const e = ch === '>' ? i + 1 : i + 2; push('', value.slice(i, e)); i = e; inTag = false;
        if (ch === '>') raw = opening;
        opening = ''; continue;
      }
      if (ch === '"' || ch === "'") {
        const end = closeOf(value, i + 1, ch, false);
        push('str', value.slice(i, end < 0 ? n : end));
        if (end < 0) return 'tag' + (opening ? '-' + opening : '') + (ch === '"' ? '"' : "'");
        i = end; continue;
      }
      if (isSpace(value.charCodeAt(i)) || ch === '=') { push('', ch); i++; continue; }
      let e = i + 1; while (e < n && !isSpace(value.charCodeAt(e)) && !'=>"\'/'.includes(value[e])) e++;
      push('attr', value.slice(i, e)); i = e;
    }
    if (raw) return 'raw-' + raw;
    return inTag ? 'tag' + (opening ? '-' + opening : '') : '';
  }

  function lineInto(text, lang, state, push, depth = 0, quick = false) {
    const spec = LANGS[lang];
    if (spec.mode === 'md') return markdownLine(text, state, push, depth, quick);
    if (spec.mode === 'html') return htmlLine(text, state, push);
    return codeLine(text, spec, state, push);
  }

  // Highlights one line. state is what the previous line of the same side left open ('' for
  // nothing). Returns { tokens: [[type, text], ...], state }; type '' is plain text. The
  // tokens always join back to exactly the input line.
  function highlightLine(text, lang, state = '') {
    const value = String(text ?? '');
    const { tokens, push } = tokenList();
    const before = typeof state === 'string' ? state : '';
    if (!Object.hasOwn(LANGS, lang)) return { tokens: value ? [['', value]] : [], state: '' };
    // A long line stays plain, but is still scanned (in linear time) for what it opens or closes.
    if (value.length > MAX_LINE) return { tokens: [['', value]], state: lineInto(value, lang, before, () => {}, 0, true) };
    return { tokens, state: lineInto(value, lang, before, push) };
  }

  // A hunk starts without knowing what earlier lines left open. A line that opens
  // with * inside a language with block comments is almost always inside a doc comment.
  function guessState(text, lang) {
    if (!Object.hasOwn(LANGS, lang) || !LANGS[lang].block) return '';
    const value = String(text ?? '').trimStart();
    return value === '*' || value.startsWith('*/') || (value.startsWith('* ') && (isWordStart(value.charCodeAt(2)) || value[2] === '@')) ? 'block' : '';
  }

  return { languageOf, highlightLine, guessState, MAX_LINE, TOKEN_TYPES };
}
