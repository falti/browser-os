import { describe, expect, it } from 'vitest';
import { quote, tokenize } from '../src/shell';

const texts = (line: string) => tokenize(line).map((t) => t.text);

describe('tokenize', () => {
  it.each([
    ['', []],
    ['   ', []],
    ['dir', ['dir']],
    ['  copy  a \t to b ', ['copy', 'a', 'to', 'b']],
    ['type "My Notes.txt"', ['type', 'My Notes.txt']],
    ['echo "a"b"c d"', ['echo', 'abc d']],
    ['echo ""', ['echo', '']],
    ['echo "say *"hi*"*nbye **"', ['echo', 'say "hi"\nbye *']],
    ['echo "open', ['echo', 'open']],
    ['dir ; a comment', ['dir']],
    ['echo "a ; b" ;c', ['echo', 'a ; b']],
    ['echo a*b', ['echo', 'a*b']],
  ])('%j', (line, expected) => {
    expect(texts(line)).toEqual(expected);
  });

  it('marks quoted arguments', () => {
    expect(tokenize('delete "all" all')).toEqual([
      { text: 'delete', quoted: false },
      { text: 'all', quoted: true },
      { text: 'all', quoted: false },
    ]);
  });
});

describe('quote', () => {
  it('writes any text as one argument that reads back unchanged', () => {
    for (const text of ['Hello.js', 'My Program.js', 'a;b', 'say "hi"', 'star*', '*"', 'two\nlines', '']) {
      expect(tokenize(`run ${quote(text)} next`), text).toEqual([
        { text: 'run', quoted: false },
        { text, quoted: true },
        { text: 'next', quoted: false },
      ]);
    }
  });
});
