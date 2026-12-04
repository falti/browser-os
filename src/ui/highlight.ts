/**
 * Syntax colouring for the text editor, DOM-free: a text is cut into spans, each of a kind
 * (or of none), which the editor paints. It works by the look of the words, not by the rules
 * of the language, so it is never wrong about what the text is; it only may colour a word
 * that a compiler would read differently.
 */

export type Language = 'js' | 'ts' | 'wat';

export type SpanKind = 'comment' | 'string' | 'keyword' | 'type' | 'number' | 'name' | 'instruction';

export interface Span {
  /** What the text is, or null for text that keeps the plain colour. */
  kind: SpanKind | null;
  text: string;
}

/** The language a file is coloured as, by the ending of its name; null for any other file. */
export function languageOf(path: string): Language | null {
  const ending = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (ending === 'js' || ending === 'mjs') return 'js';
  if (ending === 'ts') return 'ts';
  if (ending === 'wat') return 'wat';
  return null;
}

/** The spans of a text, in order and without a gap: joined, they are the text again. */
export function highlight(text: string, language: Language): Span[] {
  const spans: Span[] = [];
  const add = (kind: SpanKind | null, part: string) => {
    if (part === '') return;
    const last = spans[spans.length - 1];
    if (last && last.kind === kind) last.text += part;
    else spans.push({ kind, text: part });
  };
  if (language === 'wat') wat(text, add);
  else script(text, language === 'ts', add);
  return spans;
}

type Add = (kind: SpanKind | null, text: string) => void;

const set = (words: string) => new Set(words.split(' '));

const KEYWORDS = set(
  'break case catch class const continue debugger default delete do else export extends finally for function if import in ' +
    'instanceof let new return super switch this throw try typeof var void while with yield await null true false undefined',
);
/** Words that are keywords only where they stand as one: "type X =", but not "type = 1". */
const SOMETIMES = set('as async from get of set static');
const TS_KEYWORDS = set('enum implements interface private protected public');
const TS_SOMETIMES = set('abstract declare is keyof namespace override readonly satisfies type');
/** The types of TypeScript, and the number types of AssemblyScript. */
const TS_TYPES = set(
  'any bigint boolean never number object string symbol unknown bool i8 i16 i32 i64 isize u8 u16 u32 u64 usize f32 f64 v128',
);
/** Behind these words a slash begins a regular expression, not a division. */
const BEFORE_REGEX = set('return typeof case in of delete void throw new else do instanceof yield await');

const NUMBER = /0[xX][\da-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?/y;
const WORD = /[A-Za-z_$][\w$]*/y;

/** JavaScript, and with `typed` TypeScript and AssemblyScript. */
function script(text: string, typed: boolean, add: Add): void {
  let i = 0;
  /** The last thing that was not space or a comment: a character, or 'word' or 'value'. */
  let before = '';
  let lastWord = '';

  /** The end of a string that began at `from` with `quote`; one in quotes ends with its line. */
  const stringEnd = (from: number, quote: string) => {
    for (let at = from + 1; at < text.length; at++) {
      const char = text[at]!;
      if (char === '\\') at++;
      else if (char === quote) return at + 1;
      else if (char === '\n' && quote !== '`') return at;
    }
    return text.length;
  };

  /** The end of a regular expression that began at `from`, or -1 if the line holds none. */
  const regexEnd = (from: number) => {
    let inClass = false;
    for (let at = from + 1; at < text.length; at++) {
      const char = text[at]!;
      if (char === '\n') return -1;
      if (char === '\\') at++;
      else if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      else if (char === '/' && !inClass) {
        while (/[a-z]/.test(text[at + 1] ?? '')) at++;
        return at + 1;
      }
    }
    return -1;
  };

  while (i < text.length) {
    const char = text[i]!;
    const next = text[i + 1];
    if (char === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      add('comment', text.slice(i, end < 0 ? text.length : end));
      i = end < 0 ? text.length : end;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      add('comment', text.slice(i, end < 0 ? text.length : end + 2));
      i = end < 0 ? text.length : end + 2;
    } else if (char === '"' || char === "'" || char === '`') {
      const end = stringEnd(i, char);
      add('string', text.slice(i, end));
      i = end;
      before = 'value';
    } else if (char === '/' && (before === '' || '(,=:[!&|?{};+-*%<>~^'.includes(before) || (before === 'word' && BEFORE_REGEX.has(lastWord))) && regexEnd(i) > 0) {
      const end = regexEnd(i);
      add('string', text.slice(i, end));
      i = end;
      before = 'value';
    } else if (/\d/.test(char) || (char === '.' && /\d/.test(next ?? ''))) {
      NUMBER.lastIndex = i;
      const number = NUMBER.exec(text)?.[0] ?? char;
      add('number', number);
      i += number.length;
      before = 'value';
    } else if (/[A-Za-z_$]/.test(char)) {
      WORD.lastIndex = i;
      const word = WORD.exec(text)![0];
      i += word.length;
      // A name behind a dot is a property, whatever it is called.
      const property = before === '.';
      const after = /^[ \t]*(.?)/.exec(text.slice(i, i + 40))?.[1] ?? '';
      const standsAlone = after !== '' && !'=:,).;]?'.includes(after);
      let kind: SpanKind | null = null;
      if (property) kind = null;
      else if (KEYWORDS.has(word) || (typed && TS_KEYWORDS.has(word))) kind = 'keyword';
      else if ((SOMETIMES.has(word) || (typed && TS_SOMETIMES.has(word))) && standsAlone) kind = 'keyword';
      else if (typed && TS_TYPES.has(word)) kind = 'type';
      add(kind, word);
      before = kind === 'keyword' ? 'word' : 'value';
      lastWord = word;
    } else {
      add(null, char);
      if (!/\s/.test(char)) before = char === ')' || char === ']' || char === '}' ? 'value' : char;
      i++;
    }
  }
}

/** The words that give a module its structure. */
const WAT_KEYWORDS = set(
  'module func param result local global table memory elem data start import export type mut offset item declare block loop if then else end',
);
const WAT_TYPES = set('i32 i64 f32 f64 v128 funcref externref anyfunc extern');
const WAT_NUMBER = /^[+-]?(?:0x[\da-fA-F_]+(?:\.[\da-fA-F_]*)?(?:[pP][+-]?\d+)?|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d+)?|inf|nan(?::0x[\da-fA-F_]+)?)$/;
const WAT_WORD = /[^\s()";]+/y;

/** WebAssembly's text format. */
function wat(text: string, add: Add): void {
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    const next = text[i + 1];
    if (char === ';' && next === ';') {
      const end = text.indexOf('\n', i);
      add('comment', text.slice(i, end < 0 ? text.length : end));
      i = end < 0 ? text.length : end;
    } else if (char === '(' && next === ';') {
      // These comments may hold others.
      let depth = 0;
      let at = i;
      while (at < text.length) {
        if (text.startsWith('(;', at)) {
          depth++;
          at += 2;
        } else if (text.startsWith(';)', at)) {
          depth--;
          at += 2;
          if (depth === 0) break;
        } else at++;
      }
      add('comment', text.slice(i, at));
      i = at;
    } else if (char === '"') {
      let at = i + 1;
      while (at < text.length && text[at] !== '"' && text[at] !== '\n') at += text[at] === '\\' ? 2 : 1;
      const end = Math.min(text[at] === '"' ? at + 1 : at, text.length);
      add('string', text.slice(i, end));
      i = end;
    } else {
      WAT_WORD.lastIndex = i;
      const word = WAT_WORD.exec(text)?.[0];
      if (word === undefined) {
        add(null, char);
        i++;
        continue;
      }
      let kind: SpanKind | null = null;
      if (word.startsWith('$')) kind = 'name';
      else if (WAT_NUMBER.test(word)) kind = 'number';
      else if (WAT_TYPES.has(word)) kind = 'type';
      else if (WAT_KEYWORDS.has(word)) kind = 'keyword';
      else if (/^[a-z][\w.]*$/.test(word)) kind = 'instruction';
      add(kind, word);
      i += word.length;
    }
  }
}
