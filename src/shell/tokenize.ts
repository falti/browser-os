export interface Token {
  text: string;
  /** True when any part was inside double quotes; such a token is never a keyword or flag. */
  quoted: boolean;
}

const ESCAPES: Record<string, string> = { n: '\n', e: '\x1b' };

/**
 * Splits a command line the AmigaDOS way.
 *
 *   - Blanks separate arguments; double quotes keep blanks inside one argument.
 *   - Inside quotes, `*` escapes: `*"` is a quote, `*n` a newline, `**` a star.
 *   - An unquoted `;` starts a comment that runs to the end of the line.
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

  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inQuotes) {
      if (c === '"') {
        inQuotes = false;
      } else if (c === '*' && i + 1 < line.length) {
        const next = line[++i]!;
        current!.text += ESCAPES[next.toLowerCase()] ?? next;
      } else {
        current!.text += c;
      }
    } else if (c === '"') {
      current ??= { text: '', quoted: true };
      current.quoted = true;
      inQuotes = true;
    } else if (c === ';') {
      break;
    } else if (c === ' ' || c === '\t') {
      if (current) tokens.push(current);
      current = null;
    } else {
      current ??= { text: '', quoted: false };
      current.text += c;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}
