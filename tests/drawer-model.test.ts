import { describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { MemoryBackend } from '../src/storage/backend';
import { baseName, childPath, listDrawer, nameProblem, parentPath, samePath } from '../src/ui/drawer-model';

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
