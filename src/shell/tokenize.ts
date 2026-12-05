export interface Token {
  text: string;
  /** True when any part was inside double quotes; such a token is never a keyword or flag. */
  quoted: boolean;
  /** True for an unquoted `|`, which hands the values of one command to the next. */
  pipe?: true;
  /** True for a `{ ... }` block: `text` is it exactly as typed, braces and all. */
  block?: true;
  /**
   * For a word with `$( ... )` (a command line) or `${ ... }` (an expression) in it, outside
   * quotes: its pieces, the text between them already unquoted. `text` is then the word as typed.
   */
  parts?: TokenPart[];
}

export interface TokenPart {
  kind: 'text' | 'command' | 'expression';
  /** The text, or what stands between the brackets. */
  text: string;
  /** True when the line ended before the closing bracket. */
  unclosed?: true;
}

const ESCAPES: Record<string, string> = { n: '\n', e: '\x1b' };

/**
 * Splits a command line the AmigaDOS way.
 *
 *   - Blanks separate arguments; double quotes keep blanks inside one argument.
 *   - Inside quotes, `*` escapes: `*"` is a quote, `*n` a newline, `**` a star.
 *   - An unquoted `;` starts a comment that runs to the end of the line.
 *   - An unquoted `|` is a token of its own (with `pipe`), blanks around it or not.
 *   - A `{` that begins a word starts a block that runs to its matching `}`: one token (with
 *     `block`), kept exactly as typed, so `>`, `|`, `;` and quotes inside are an expression's.
 *     Strings in it ('...', "...", `...`) may hold braces. Without its `}` it runs to the end.
 *   - `$(` and `${` outside quotes run to their `)` or `}`, and make the word one of `parts`.
 *   - A line end counts as a blank.
 *   - A missing closing quote ends at the end of the line.
 */
/**
 * Writes `text` as one quoted argument that tokenize() reads back unchanged, whatever it
 * contains: blanks, semicolons, quotes, stars, newlines.
 */
export function quote(text: string): string {
  return `"${text.replace(/[*"]/g, '*$&').replace(/\n/g, '*n')}"`;
}

export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let current: Token | null = null;
  let inQuotes = false;
  /** Adds unquoted or quoted text to the word, and to its last piece if it has pieces. */
  const add = (text: string, raw = text) => {
    current!.text += current!.parts ? raw : text;
    const last = current!.parts?.at(-1);
    if (!current!.parts) return;
    if (last?.kind === 'text') last.text += text;
    else current!.parts.push({ kind: 'text', text });
  };

  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inQuotes) {
      if (c === '"') {
        inQuotes = false;
        if (current!.parts) current!.text += c;
      } else if (c === '*' && i + 1 < line.length) {
        const next = line[++i]!;
        add(ESCAPES[next.toLowerCase()] ?? next, `*${next}`);
      } else {
        add(c);
      }
    } else if (c === '"') {
      current ??= { text: '', quoted: true };
      current.quoted = true;
      if (current.parts) current.text += c;
      inQuotes = true;
    } else if (c === ';') {
      break;
    } else if (c === '$' && (line[i + 1] === '(' || line[i + 1] === '{')) {
      const command = line[i + 1] === '(';
      const end = command ? commandEnd(line, i + 2, ')') : blockEnd(line, i + 1);
      current ??= { text: '', quoted: false };
      // The word so far, as typed, becomes its first piece.
      current.parts ??= current.text === '' ? [] : [{ kind: 'text', text: current.text }];
      current.text += line.slice(i, end + 1);
      const closed = end < line.length && line[end] === (command ? ')' : '}');
      current.parts.push({ kind: command ? 'command' : 'expression', text: line.slice(i + 2, closed ? end : line.length), ...(closed ? {} : { unclosed: true as const }) });
      i = end;
    } else if (c === '{' && !current) {
      const end = blockEnd(line, i);
      tokens.push({ text: line.slice(i, end + 1), quoted: false, block: true });
      i = end;
    } else if (c === '|') {
      if (current) tokens.push(current);
      current = null;
      tokens.push({ text: '|', quoted: false, pipe: true });
    } else if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      if (current) tokens.push(current);
      current = null;
    } else {
      current ??= { text: '', quoted: false };
      add(c);
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

/** The index of the `}` that closes the block opening at `start`, or the last index of the line. */
function blockEnd(line: string, start: number): number {
  let depth = 0;
  let quote = '';
  for (let i = start; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
    } else if (c === '{') {
      depth++;
    } else if (c === '}' && --depth === 0) {
      return i;
    }
  }
  return line.length - 1;
}

/**
 * Where the command line that begins at `start` ends: the index of the first of the `stops`
 * characters that stands outside quotes, `{ }` blocks and `$( )`, or the end of `text`.
 * With `comments`, a `;` outside quotes runs to the end of its line and hides any stop there
 * but a line end. A line end inside a block or `$( )` does not stop.
 */
export function commandEnd(text: string, start: number, stops: string, comments = false): number {
  let inQuotes = false;
  let wordStart = true;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') inQuotes = false;
      else if (c === '*') i++;
      else if (c === '\n' && stops.includes('\n')) return i;
      continue;
    }
    if (stops.includes(c)) return i;
    if (c === '"') {
      inQuotes = true;
    } else if (c === ';' && comments) {
      const end = text.indexOf('\n', i);
      return end < 0 ? text.length : end;
    } else if (wordStart && c === '$' && text[i + 1] === '(') {
      i = Math.min(commandEnd(text, i + 2, ')'), text.length - 1);
    } else if (wordStart && (c === '{' || (c === '$' && text[i + 1] === '{'))) {
      i = blockEnd(text, c === '$' ? i + 1 : i);
    }
    wordStart = c === ' ' || c === '\t' || c === '|' || c === '\n';
  }
  return text.length;
}
