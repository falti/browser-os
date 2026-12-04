import { describe, expect, it } from 'vitest';
import { createFileSystem } from '../src/boot';
import { STARTUP_SEQUENCE } from '../src/seed';
import { Shell } from '../src/shell';
import { MemoryBackend } from '../src/storage/backend';

const names = (fs: ReturnType<typeof createFileSystem>, path: string) => fs.readDir(path).map((e) => e.name);

describe('first boot', () => {
  it('fills System: and Work: and leaves RAM: empty', () => {
    const fs = createFileSystem(new MemoryBackend());
    expect(names(fs, 'System:')).toEqual(['Prefs', 'S']);
    expect(names(fs, 'System:S')).toEqual(['Startup-Sequence']);
    expect(names(fs, 'Work:')).toEqual(['Downloads', 'Projects', 'ReadMe']);
    expect(fs.readFile('Work:ReadMe')).toContain('Welcome to Browser OS.');
    expect(names(fs, 'RAM:')).toEqual([]);
  });

  it('ships a Startup-Sequence that runs cleanly', () => {
    const fs = createFileSystem(new MemoryBackend());
    const result = new Shell(fs).run(`execute ${STARTUP_SEQUENCE}`);
    expect(result).toEqual({
      output: 'Browser OS 0.1\nType "help" for a list of commands.',
      ok: true,
      clear: false,
    });
  });

  it('does not bring deleted files back on the next boot', () => {
    const backend = new MemoryBackend();
    const first = createFileSystem(backend);
    first.remove('Work:ReadMe');
    first.remove('System:S', { recursive: true });
    first.remove('System:Prefs');

    const second = createFileSystem(backend);
    expect(names(second, 'Work:')).toEqual(['Downloads', 'Projects']);
    expect(names(second, 'System:')).toEqual([]);
  });

  it('leaves a volume alone that already holds files', () => {
    const backend = new MemoryBackend();
    createFileSystem(backend).writeFile('Work:Mine', 'x');
    backend.remove('bos:seeded:work'); // as if this disk came from before seeding existed

    const fs = createFileSystem(backend);
    expect(names(fs, 'Work:')).toEqual(['Downloads', 'Mine', 'Projects', 'ReadMe']);
    fs.remove('Work:ReadMe');
    backend.remove('bos:seeded:work');
    expect(names(createFileSystem(backend), 'Work:')).toEqual(['Downloads', 'Mine', 'Projects']);
  });
});
