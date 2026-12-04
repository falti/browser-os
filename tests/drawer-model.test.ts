import { describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { MemoryBackend } from '../src/storage/backend';
import {
  baseName,
  childPath,
  dropAction,
  isProgram,
  duplicate,
  listDrawer,
  movedPath,
  nameProblem,
  parentPath,
  samePath,
  topLevel,
} from '../src/ui/drawer-model';

describe('drawer paths', () => {
  it('builds the path of something in a drawer', () => {
    expect(childPath('Work:', 'Projects')).toBe('Work:Projects');
    expect(childPath('Work:Projects', 'Notes.txt')).toBe('Work:Projects/Notes.txt');
  });

  it('finds the parent drawer, and none above the root of a disk', () => {
    expect(parentPath('Work:Projects/Notes.txt')).toBe('Work:Projects');
    expect(parentPath('Work:Projects')).toBe('Work:');
    expect(parentPath('Work:')).toBeNull();
  });

  it('names a path by its last part, a disk by its name', () => {
    expect(baseName('Work:Projects/Notes.txt')).toBe('Notes.txt');
    expect(baseName('Work:')).toBe('Work:');
  });

  it('compares paths without regard to case or a trailing slash', () => {
    expect(samePath('Work:Projects', 'work:projects/')).toBe(true);
    expect(samePath('Work:Projects', 'Work:Project')).toBe(false);
    expect(samePath('Work:Projects', 'RAM:Projects')).toBe(false);
  });
});

describe('nameProblem', () => {
  it('accepts ordinary names, with blanks and dots', () => {
    expect(nameProblem('My Notes.txt')).toBeNull();
  });

  it('refuses empty names and path characters', () => {
    expect(nameProblem('')).not.toBeNull();
    expect(nameProblem('   ')).not.toBeNull();
    expect(nameProblem('a/b')).not.toBeNull();
    expect(nameProblem('RAM:x')).not.toBeNull();
  });
});

describe('listDrawer', () => {
  const fs = new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 64 * 1024 })]);
  fs.writeFile('Work:alpha.txt', 'a');
  fs.makeDir('Work:Zoo');
  fs.makeDir('Work:Books');
  fs.writeFile('Work:Books/One', '1');

  it('lists drawers before files, each sorted by name, with absolute paths', () => {
    expect(listDrawer(fs, 'Work:')).toEqual([
      { name: 'Books', path: 'Work:Books', kind: 'drawer' },
      { name: 'Zoo', path: 'Work:Zoo', kind: 'drawer' },
      { name: 'alpha.txt', path: 'Work:alpha.txt', kind: 'file' },
    ]);
    expect(listDrawer(fs, 'Work:Books')).toEqual([{ name: 'One', path: 'Work:Books/One', kind: 'file' }]);
  });

  it('throws for a drawer that is not there', () => {
    expect(() => listDrawer(fs, 'Work:Nowhere')).toThrow();
  });
});

describe('dropAction', () => {
  it('moves within a disk and copies onto another', () => {
    expect(dropAction('Work:Notes.txt', 'Work:Projects')).toEqual({ kind: 'move', to: 'Work:Projects/Notes.txt' });
    expect(dropAction('Work:Projects/Notes.txt', 'work:')).toEqual({ kind: 'move', to: 'work:Notes.txt' });
    expect(dropAction('Work:Projects', 'RAM:')).toEqual({ kind: 'copy', to: 'RAM:Projects' });
  });

  it('does nothing when the icon is dropped where it already is', () => {
    expect(dropAction('Work:Projects/Notes.txt', 'work:projects')).toEqual({ kind: 'none' });
    expect(dropAction('Work:Notes.txt', 'Work:')).toEqual({ kind: 'none' });
  });

  it('refuses to put a drawer into itself or below itself, and to move a disk', () => {
    expect(dropAction('Work:Projects', 'Work:Projects').kind).toBe('refuse');
    expect(dropAction('Work:Projects', 'Work:projects/Deep/Deeper').kind).toBe('refuse');
    expect(dropAction('Work:', 'RAM:').kind).toBe('refuse');
    expect(dropAction('Work:Pro', 'Work:Projects').kind).toBe('move');
  });
});

describe('movedPath', () => {
  it('follows a moved file, and files in a moved drawer', () => {
    expect(movedPath('Work:a/Notes', 'Work:a/Notes', 'Work:b/Notes')).toBe('Work:b/Notes');
    expect(movedPath('Work:a/Deep/Notes', 'work:A', 'Work:b/New')).toBe('Work:b/New/Deep/Notes');
  });

  it('leaves other paths alone', () => {
    expect(movedPath('Work:ab/Notes', 'Work:a', 'Work:c')).toBe('Work:ab/Notes');
    expect(movedPath('RAM:a/Notes', 'Work:a', 'Work:c')).toBe('RAM:a/Notes');
  });
});

describe('topLevel', () => {
  it('drops doubles and what lies inside another path of the group', () => {
    expect(topLevel(['Work:a', 'Work:b/c', 'work:A', 'Work:a/deep/f', 'Work:b'])).toEqual(['Work:a', 'Work:b']);
  });

  it('keeps paths that only look alike', () => {
    expect(topLevel(['Work:a', 'Work:ab', 'RAM:a/f'])).toEqual(['Work:a', 'Work:ab', 'RAM:a/f']);
  });
});

describe('copying', () => {
  it('a drop with the copy key copies within a disk too, and duplicates where the icon already is', () => {
    expect(dropAction('Work:Notes.txt', 'Work:Projects', true)).toEqual({ kind: 'copy', to: 'Work:Projects/Notes.txt' });
    expect(dropAction('Work:Notes.txt', 'RAM:', true)).toEqual({ kind: 'copy', to: 'RAM:Notes.txt' });
    expect(dropAction('Work:Projects/Notes.txt', 'Work:Projects', true)).toEqual({ kind: 'duplicate' });
    expect(dropAction('Work:Projects', 'Work:Projects/Deep', true).kind).toBe('refuse');
  });

  it('duplicate copies beside the original and numbers further copies', () => {
    const fs = new FileSystem([new Volume('Work', new MemoryBackend(), { capacity: 64 * 1024 })]);
    fs.makeDir('Work:Box');
    fs.writeFile('Work:Box/Notes.txt', 'n');
    expect(duplicate(fs, 'Work:Box/Notes.txt')).toBe('Work:Box/Copy of Notes.txt');
    expect(duplicate(fs, 'Work:Box/Notes.txt')).toBe('Work:Box/Copy of Notes 2.txt');
    expect(fs.readFile('Work:Box/Copy of Notes 2.txt')).toBe('n');

    expect(duplicate(fs, 'Work:Box')).toBe('Work:Copy of Box');
    expect(fs.readDir('Work:Copy of Box').map((e) => e.name)).toEqual(['Copy of Notes 2.txt', 'Copy of Notes.txt', 'Notes.txt']);
    expect(() => duplicate(fs, 'Work:')).toThrow();
  });
});

describe('isProgram', () => {
  it('tells a program by its ending, in any case', () => {
    expect(isProgram('Hello.js')).toBe(true);
    expect(isProgram('HELLO.JS')).toBe(true);
    expect(isProgram('Hello.wasm')).toBe(true);
    expect(isProgram('.wasm')).toBe(false);
    expect(isProgram('Notes.txt')).toBe(false);
    expect(isProgram('Hello.js.txt')).toBe(false);
    expect(isProgram('js')).toBe(false);
    expect(isProgram('.js')).toBe(false);
  });
});
