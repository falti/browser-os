import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import { MemoryBackend } from '../src/storage/backend';
import { freeName } from '../src/ui/drawer-model';
import {
  emptyTrash,
  isInTrash,
  isTrashDrawer,
  listTrash,
  moveToTrash,
  trashDrawer,
} from '../src/ui/trash';

let fs: FileSystem;

beforeEach(() => {
  const backend = new MemoryBackend();
  fs = new FileSystem([
    new Volume('Work', backend, { capacity: 64 * 1024 }),
    new Volume('RAM', backend, { capacity: 64 * 1024 }),
  ]);
});

describe('trash paths', () => {
  it('finds the trash drawer of a disk', () => {
    expect(trashDrawer('Work:Projects/Notes.txt')).toBe('Work:Trashcan');
    expect(trashDrawer('RAM:')).toBe('RAM:Trashcan');
  });

  it('tells the trash drawer, what is in it, and everything else apart', () => {
    expect(isTrashDrawer('Work:trashcan')).toBe(true);
    expect(isTrashDrawer('Work:Projects/Trashcan')).toBe(false);
    expect(isTrashDrawer('Work:')).toBe(false);
    expect(isInTrash('Work:Trashcan/Notes')).toBe(true);
    expect(isInTrash('Work:TRASHCAN/Old/Deep')).toBe(true);
    expect(isInTrash('Work:Trashcan')).toBe(false);
    expect(isInTrash('Work:Projects/Trashcan/Notes')).toBe(false);
  });
});

describe('freeName', () => {
  it('keeps a name that is free', () => {
    expect(freeName(['a', 'b'], 'Notes.txt')).toBe('Notes.txt');
  });

  it('numbers a taken name before its extension, whatever the case', () => {
    expect(freeName(['notes.TXT'], 'Notes.txt')).toBe('Notes 2.txt');
    expect(freeName(['Notes.txt', 'Notes 2.txt'], 'Notes.txt')).toBe('Notes 3.txt');
    expect(freeName(['Old'], 'Old')).toBe('Old 2');
    expect(freeName(['.hidden'], '.hidden')).toBe('.hidden 2');
  });
});

describe('moveToTrash', () => {
  it('makes the trash drawer on the disk of the file and moves the file there', () => {
    fs.makeDir('Work:Projects');
    fs.writeFile('Work:Projects/Notes.txt', 'n');
    expect(moveToTrash(fs, 'Work:Projects/Notes.txt')).toBe('Work:Trashcan/Notes.txt');
    expect(fs.readFile('Work:Trashcan/Notes.txt')).toBe('n');
    expect(fs.exists('Work:Projects/Notes.txt')).toBe(false);
    expect(fs.exists('RAM:Trashcan')).toBe(false);
  });

  it('moves a drawer with what is in it, and numbers a name the trash already has', () => {
    fs.makeDir('Work:Old');
    fs.writeFile('Work:Old/f', '1');
    moveToTrash(fs, 'Work:Old');
    fs.makeDir('Work:Old');
    expect(moveToTrash(fs, 'Work:Old')).toBe('Work:Trashcan/Old 2');
    expect(fs.readFile('Work:Trashcan/Old/f')).toBe('1');
  });

  it('leaves alone what is in the trash already', () => {
    fs.writeFile('Work:a', '');
    const to = moveToTrash(fs, 'Work:a')!;
    expect(moveToTrash(fs, to)).toBeNull();
    expect(fs.exists(to)).toBe(true);
  });

  it('refuses a trash drawer, a disk and a missing file', () => {
    fs.makeDir('Work:Trashcan');
    expect(() => moveToTrash(fs, 'Work:Trashcan')).toThrow('Object is in use');
    expect(() => moveToTrash(fs, 'Work:')).toThrow('Object is in use');
    expect(() => moveToTrash(fs, 'RAM:Nothing')).toThrow('Object not found');
    expect(fs.exists('RAM:Trashcan')).toBe(false);
  });
});

describe('listTrash and emptyTrash', () => {
  it('cover the trash drawers of all disks', () => {
    expect(listTrash(fs)).toEqual([]);
    expect(emptyTrash(fs)).toBe(0);

    fs.writeFile('Work:a', '');
    fs.makeDir('RAM:Stuff');
    fs.writeFile('RAM:Stuff/b', '');
    moveToTrash(fs, 'Work:a');
    moveToTrash(fs, 'RAM:Stuff');
    expect(listTrash(fs).map((e) => e.path)).toEqual(['Work:Trashcan/a', 'RAM:Trashcan/Stuff']);

    expect(emptyTrash(fs)).toBe(2);
    expect(listTrash(fs)).toEqual([]);
    expect(fs.exists('Work:Trashcan')).toBe(true);
  });

  it('ignore a file that merely has the name', () => {
    fs.writeFile('Work:Trashcan', 'not a drawer');
    expect(listTrash(fs)).toEqual([]);
  });
});
