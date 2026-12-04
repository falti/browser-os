import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, FsError, Volume, type FsErrorCode } from '../src/fs';
import { MemoryBackend } from '../src/storage/backend';

function expectFsError(fn: () => unknown, code: FsErrorCode): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(FsError);
    expect((e as FsError).code).toBe(code);
    return;
  }
  throw new Error(`expected FsError "${code}", but nothing was thrown`);
}

let backend: MemoryBackend;
let clock: number;
let fs: FileSystem;

function mountAll(): FileSystem {
  const now = () => clock;
  return new FileSystem([
    new Volume('Work', backend, { capacity: 1000, now }),
    new Volume('System', backend, { capacity: 1000, now }),
  ]);
}

beforeEach(() => {
  backend = new MemoryBackend();
  clock = 1000;
  fs = mountAll();
});

describe('folders', () => {
  it('starts with empty volumes', () => {
    expect(fs.readDir('Work:')).toEqual([]);
    expect(fs.stat('Work:')).toMatchObject({ name: 'Work', type: 'dir' });
  });

  it('creates and lists folders, sorted by name', () => {
    fs.makeDir('Work:Projects');
    fs.makeDir('Work:music');
    fs.makeDir('Work:Projects/Demo');
    expect(fs.readDir('Work:').map((e) => e.name)).toEqual(['music', 'Projects']);
    expect(fs.readDir('Work:Projects').map((e) => e.name)).toEqual(['Demo']);
  });

  it('refuses a duplicate, a missing parent and a bad name', () => {
    fs.makeDir('Work:Projects');
    expectFsError(() => fs.makeDir('Work:PROJECTS'), 'exists');
    expectFsError(() => fs.makeDir('Work:a/b'), 'not-found');
    expectFsError(() => fs.makeDir('Work:'), 'invalid-path');
    expectFsError(() => fs.makeDir('Work:' + 'x'.repeat(108)), 'invalid-name');
  });

  it('creates missing parents on request', () => {
    fs.makeDir('Work:a/b/c', { parents: true });
    fs.makeDir('Work:a/b/c', { parents: true });
    expect(fs.stat('Work:a/b/c').type).toBe('dir');
    fs.writeFile('Work:a/file', '');
    expectFsError(() => fs.makeDir('Work:a/file/x', { parents: true }), 'not-dir');
  });

  it('reports an unknown volume', () => {
    expectFsError(() => fs.readDir('DF0:'), 'no-volume');
  });
});

describe('files', () => {
  it('writes, reads, overwrites and appends', () => {
    fs.writeFile('Work:Notes.txt', 'hello');
    expect(fs.readFile('Work:Notes.txt')).toBe('hello');
    fs.writeFile('Work:Notes.txt', 'bye');
    expect(fs.readFile('Work:Notes.txt')).toBe('bye');
    fs.writeFile('Work:Notes.txt', '!', { append: true });
    expect(fs.readFile('Work:Notes.txt')).toBe('bye!');
    fs.writeFile('Work:New.txt', 'x', { append: true });
    expect(fs.readFile('Work:New.txt')).toBe('x');
  });

  it('records size in bytes and the modification time', () => {
    fs.writeFile('Work:a', 'grün');
    expect(fs.stat('Work:a')).toEqual({
      name: 'a',
      type: 'file',
      size: 5,
      modified: 1000,
      protection: '----rwed',
    });
    clock = 2000;
    fs.writeFile('Work:a', '');
    expect(fs.stat('Work:a')).toMatchObject({ size: 0, modified: 2000 });
  });

  it('is case-insensitive but keeps the original case', () => {
    fs.makeDir('Work:Projects');
    fs.writeFile('Work:Projects/Notes.txt', 'a');
    expect(fs.readFile('work:PROJECTS/notes.TXT')).toBe('a');
    fs.writeFile('Work:projects/NOTES.txt', 'b');
    expect(fs.readDir('Work:Projects').map((e) => e.name)).toEqual(['Notes.txt']);
    expect(fs.realPath('work:projects/notes.txt')).toBe('Work:Projects/Notes.txt');
  });

  it('keeps folders and files apart', () => {
    fs.makeDir('Work:d');
    fs.writeFile('Work:f', '');
    expectFsError(() => fs.readFile('Work:d'), 'not-file');
    expectFsError(() => fs.writeFile('Work:d', 'x'), 'not-file');
    expectFsError(() => fs.readDir('Work:f'), 'not-dir');
    expectFsError(() => fs.writeFile('Work:f/x', ''), 'not-dir');
    expectFsError(() => fs.readFile('Work:missing'), 'not-found');
    expect(fs.exists('Work:f')).toBe(true);
    expect(fs.exists('Work:f/x')).toBe(false);
    expect(fs.exists('Work:missing')).toBe(false);
  });

  it('treats JavaScript property names as ordinary file names', () => {
    for (const name of ['__proto__', 'constructor', 'toString']) {
      expect(fs.exists(`Work:${name}`)).toBe(false);
      fs.writeFile(`Work:${name}`, name);
      expect(fs.readFile(`Work:${name}`)).toBe(name);
    }
    expect(fs.readDir('Work:')).toHaveLength(3);
  });
});

describe('remove', () => {
  it('deletes files and empty folders', () => {
    fs.writeFile('Work:f', 'data');
    fs.makeDir('Work:d');
    fs.remove('Work:f');
    fs.remove('Work:d');
    expect(fs.readDir('Work:')).toEqual([]);
    expectFsError(() => fs.remove('Work:f'), 'not-found');
  });

  it('needs "recursive" for a folder with contents, and leaves no keys behind', () => {
    const keysWhenEmpty = backend.keys('bos:fs:work:').length;
    fs.makeDir('Work:d/e', { parents: true });
    fs.writeFile('Work:d/e/f', 'data');
    expectFsError(() => fs.remove('Work:d'), 'dir-not-empty');
    fs.remove('Work:d', { recursive: true });
    expect(fs.readDir('Work:')).toEqual([]);
    expect(backend.keys('bos:fs:work:')).toHaveLength(keysWhenEmpty);
    expect(fs.volumes()[0]).toMatchObject({ used: 0 });
  });

  it('never deletes a volume root', () => {
    expectFsError(() => fs.remove('Work:', { recursive: true }), 'protected');
  });
});

describe('rename', () => {
  beforeEach(() => {
    fs.makeDir('Work:a/b', { parents: true });
    fs.writeFile('Work:a/b/f', 'data');
    fs.makeDir('Work:c');
  });

  it('renames in place, including a change of case only', () => {
    fs.rename('Work:a/b/f', 'Work:a/b/g');
    expect(fs.readFile('Work:a/b/g')).toBe('data');
    expect(fs.exists('Work:a/b/f')).toBe(false);
    fs.rename('Work:a', 'Work:A');
    expect(fs.realPath('work:a')).toBe('Work:A');
  });

  it('moves a folder with its contents', () => {
    fs.rename('Work:a/b', 'Work:c/b2');
    expect(fs.readFile('Work:c/b2/f')).toBe('data');
    expect(fs.readDir('Work:a')).toEqual([]);
  });

  it('refuses an occupied target, a move into itself and another volume', () => {
    expectFsError(() => fs.rename('Work:a', 'Work:c'), 'exists');
    expectFsError(() => fs.rename('Work:a', 'Work:a/b/a'), 'invalid-path');
    expectFsError(() => fs.rename('Work:a', 'System:a'), 'cross-device');
    expectFsError(() => fs.rename('Work:', 'Work:c/w'), 'protected');
    expect(fs.readFile('Work:a/b/f')).toBe('data');
  });
});

describe('copy', () => {
  beforeEach(() => {
    fs.makeDir('Work:a/b', { parents: true });
    fs.writeFile('Work:a/f', 'one');
    fs.writeFile('Work:a/b/g', 'two');
  });

  it('copies a file to a new name, into a folder and across volumes', () => {
    fs.copy('Work:a/f', 'Work:f2');
    fs.copy('Work:a/f', 'Work:a/b');
    fs.copy('Work:a/f', 'System:');
    expect(fs.readFile('Work:f2')).toBe('one');
    expect(fs.readFile('Work:a/b/f')).toBe('one');
    expect(fs.readFile('System:f')).toBe('one');
  });

  it('copies a folder tree only with "recursive"', () => {
    expectFsError(() => fs.copy('Work:a', 'System:a'), 'not-file');
    fs.copy('Work:a', 'System:backup', { recursive: true });
    expect(fs.readFile('System:backup/f')).toBe('one');
    expect(fs.readFile('System:backup/b/g')).toBe('two');
  });

  it('refuses to copy a folder into itself', () => {
    expectFsError(() => fs.copy('Work:a', 'work:A/b/copy', { recursive: true }), 'invalid-path');
    expect(fs.exists('Work:a/b/copy')).toBe(false);
  });
});

describe('protection', () => {
  it('enforces the read, write and delete bits', () => {
    fs.writeFile('Work:f', 'data');
    fs.setProtection('Work:f', '--------');
    expectFsError(() => fs.readFile('Work:f'), 'protected');
    expectFsError(() => fs.writeFile('Work:f', 'x'), 'protected');
    expectFsError(() => fs.remove('Work:f'), 'protected');
    fs.setProtection('Work:f', '----rwed');
    fs.remove('Work:f');
  });

  it('does not delete a tree that holds a protected file', () => {
    fs.makeDir('Work:d');
    fs.writeFile('Work:d/keep', 'data');
    fs.writeFile('Work:d/other', 'data');
    fs.setProtection('Work:d/keep', '----rwe-');
    expectFsError(() => fs.remove('Work:d', { recursive: true }), 'protected');
    expect(fs.readDir('Work:d')).toHaveLength(2);
  });

  it('rejects malformed bits', () => {
    fs.writeFile('Work:f', '');
    expectFsError(() => fs.setProtection('Work:f', 'rwed'), 'invalid-name');
  });
});

describe('capacity', () => {
  it('tracks used and free space per volume', () => {
    fs.writeFile('Work:a', 'x'.repeat(300));
    fs.writeFile('Work:a', 'x'.repeat(100));
    fs.writeFile('Work:b', 'x'.repeat(50));
    expect(fs.volumes()).toEqual([
      { name: 'Work', capacity: 1000, used: 150, free: 850 },
      { name: 'System', capacity: 1000, used: 0, free: 1000 },
    ]);
  });

  it('reports "Disk full" and keeps the old contents', () => {
    fs.writeFile('Work:a', 'old');
    expectFsError(() => fs.writeFile('Work:a', 'x'.repeat(1001)), 'disk-full');
    expectFsError(() => fs.writeFile('Work:b', 'x'.repeat(998)), 'disk-full');
    expect(fs.readFile('Work:a')).toBe('old');
    expect(fs.exists('Work:b')).toBe(false);
    fs.writeFile('Work:b', 'x'.repeat(997));
    expect(fs.volumes()[0]).toMatchObject({ free: 0 });
  });
});

describe('persistence', () => {
  it('finds everything again after a remount on the same storage', () => {
    fs.makeDir('Work:Projects');
    fs.writeFile('Work:Projects/Notes.txt', 'still here');
    fs.writeFile('System:Startup-Sequence', 'echo hi');

    const again = mountAll();
    expect(again.readFile('Work:Projects/Notes.txt')).toBe('still here');
    expect(again.readFile('System:Startup-Sequence')).toBe('echo hi');
    expect(again.volumes()[0]).toMatchObject({ used: 10 });
  });

  it('shows changes made through a second mount straight away', () => {
    const otherTab = mountAll();
    otherTab.writeFile('Work:shared', 'from the other tab');
    expect(fs.readFile('Work:shared')).toBe('from the other tab');
  });

  it('refuses to mount a volume written by an unknown schema version', () => {
    fs.writeFile('Work:f', 'data');
    backend.set('bos:fs:work:meta', JSON.stringify({ version: 99 }));
    expectFsError(mountAll, 'bad-volume');
    expect(backend.get('bos:fs:work:d:2')).toBe('data');
  });
});
