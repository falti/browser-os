import { describe, expect, it } from 'vitest';
import { createFileSystem, factoryReset } from '../src/boot';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';
import { WindowMemory } from '../src/ui/window-memory';

describe('factoryReset', () => {
  it('removes the disks, the seed marks and the remembered windows, and nothing else', () => {
    const store = new MemoryBackend();
    store.set('theme', 'dark'); // somebody else's key in the same store
    const fs = createFileSystem(store);
    fs.writeFile('Work:Mine.txt', 'mine');
    fs.remove('Work:ReadMe');
    new WindowMemory(store).save([{ window: { kind: 'about' }, rect: { x: 1, y: 2, width: 300, height: 200 } }]);

    const log = new SysLog();
    const removed = factoryReset(store, log);
    expect(removed).toBeGreaterThan(5);
    expect(store.keys('bos:')).toEqual([]);
    expect(store.get('theme')).toBe('dark');
    expect(log.entries().map((e) => `${e.level} ${e.source}`)).toEqual(['warn boot']);
  });

  it('lets the next start seed the disks as new', () => {
    const store = new MemoryBackend();
    const before = createFileSystem(store);
    const fresh = before.readDir('Work:').map((e) => e.name);
    before.writeFile('Work:Mine.txt', 'mine');
    before.remove('Work:ReadMe');
    before.writeFile('System:S/Startup-Sequence', 'echo changed');

    factoryReset(store);
    const after = createFileSystem(store);
    expect(after.readDir('Work:').map((e) => e.name)).toEqual(fresh);
    expect(after.exists('Work:Mine.txt')).toBe(false);
    expect(after.readFile('System:S/Startup-Sequence')).not.toBe('echo changed');
    expect(new WindowMemory(store).session()).toBeNull();
  });

  it('is harmless on an empty store', () => {
    expect(factoryReset(new MemoryBackend())).toBe(0);
  });
});
