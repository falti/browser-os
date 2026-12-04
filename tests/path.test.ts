import { describe, expect, it } from 'vitest';
import { FsError, resolvePath } from '../src/fs';

describe('resolvePath', () => {
  const cwd = 'Work:Projects/Demo';

  it.each([
    ['Work:Projects/Notes.txt', 'Work:Projects/Notes.txt'],
    ['Work:', 'Work:'],
    ['RAM:T/', 'RAM:T'],
    ['', 'Work:Projects/Demo'],
    ['src', 'Work:Projects/Demo/src'],
    ['src/main.c', 'Work:Projects/Demo/src/main.c'],
    ['/', 'Work:Projects'],
    ['//', 'Work:'],
    ['///', 'Work:'],
    ['/Music', 'Work:Projects/Music'],
    ['src//docs', 'Work:Projects/Demo/docs'],
    ['src//', 'Work:Projects/Demo'],
    [':', 'Work:'],
    [':Prefs', 'Work:Prefs'],
    ['System:C//Libs', 'System:Libs'],
  ])('%j -> %j', (input, expected) => {
    expect(resolvePath(input, cwd)).toBe(expected);
  });

  it('rejects a relative path without a current directory', () => {
    expect(() => resolvePath('src')).toThrow(FsError);
  });

  it('rejects a second colon', () => {
    expect(() => resolvePath('Work:a:b')).toThrow(FsError);
  });
});
