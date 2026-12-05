import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createFileSystem } from '../src/boot';
import { CachedBackend, type AsyncStore, type Change } from '../src/storage/cached';
import { IndexedDbStore } from '../src/storage/indexeddb';
import {
  databaseName,
  DEFAULT_MACHINE,
  machineAddress,
  machineFromSearch,
  machineNameProblem,
  machineOfDatabase,
  machineOfLock,
  suggestMachineName,
  openMachineStore,
  hypervisorAddress,
  machinePageAddress,
  wantsHypervisor,
  asksToShow,
} from '../src/storage/machine';

/** An AsyncStore in memory that records its batches and can be told to refuse them. */
class FakeStore implements AsyncStore {
  readonly data = new Map<string, string>();
  readonly batches: Change[][] = [];
  refuse = false;

  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) this.data.set(k, v);
  }

  load(): Promise<Map<string, string>> {
    return Promise.resolve(new Map(this.data));
  }

  async write(changes: Change[]): Promise<void> {
    await Promise.resolve();
    if (this.refuse) throw new Error('full');
    this.batches.push(changes);
    for (const [key, value] of changes) {
      if (value === null) this.data.delete(key);
      else this.data.set(key, value);
    }
  }
}

/** A stand-in for localStorage. */
class FakeStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('CachedBackend', () => {
  it('starts with what the store holds and answers at once', async () => {
    const backend = await CachedBackend.open(new FakeStore({ 'bos:a': '1', 'bos:b': '2', other: '3' }));
    expect(backend.get('bos:a')).toBe('1');
    expect(backend.keys('bos:').sort()).toEqual(['bos:a', 'bos:b']);
    backend.set('bos:c', 'x');
    expect(backend.get('bos:c')).toBe('x');
  });

  it('hands the changes of one moment over as one batch, the last change of a key winning', async () => {
    const store = new FakeStore({ 'bos:old': 'o' });
    const backend = await CachedBackend.open(store);
    backend.set('bos:a', '1');
    backend.set('bos:a', '2');
    backend.set('bos:b', '3');
    backend.remove('bos:old');
    backend.remove('bos:never'); // not there: no change
    expect(backend.busy).toBe(true);
    await backend.flush();
    expect(backend.busy).toBe(false);
    expect(store.batches).toEqual([
      [
        ['bos:a', '2'],
        ['bos:b', '3'],
        ['bos:old', null],
      ],
    ]);
    expect(Object.fromEntries(store.data)).toEqual({ 'bos:a': '2', 'bos:b': '3' });
  });

  it('writes on its own a moment after a change', async () => {
    const store = new FakeStore();
    const backend = await CachedBackend.open(store);
    backend.set('bos:a', '1');
    await tick();
    await tick();
    expect(store.data.get('bos:a')).toBe('1');
  });

  it('keeps changes made while a batch is written for the next one, in order', async () => {
    const store = new FakeStore();
    const backend = await CachedBackend.open(store);
    backend.set('bos:a', '1');
    const first = backend.flush();
    backend.set('bos:a', '2');
    await first;
    await backend.flush();
    expect(store.data.get('bos:a')).toBe('2');
    expect(store.batches.map((b) => b.map(([, v]) => v))).toEqual([['1'], ['2']]);
  });

  it('reports a refused batch, keeps the change and writes it with the next', async () => {
    const store = new FakeStore();
    const errors: unknown[] = [];
    const backend = await CachedBackend.open(store, (e) => errors.push(e));
    store.refuse = true;
    backend.set('bos:a', '1');
    await backend.flush();
    expect(errors.length).toBe(1);
    expect(backend.busy).toBe(true);
    expect(backend.get('bos:a')).toBe('1');

    store.refuse = false;
    backend.set('bos:b', '2');
    await backend.flush();
    expect(backend.busy).toBe(false);
    expect(Object.fromEntries(store.data)).toEqual({ 'bos:a': '1', 'bos:b': '2' });
  });

  it('carries a whole filesystem across a restart', async () => {
    const store = new FakeStore();
    const before = createFileSystem(await CachedBackend.open(store));
    before.writeFile('Work:Mine.txt', 'mine');
    before.writeBytes('Work:Blob.bin', new Uint8Array([0, 1, 2, 255]));
    await tick();
    await tick();
    const after = createFileSystem(await CachedBackend.open(store));
    expect(after.readFile('Work:Mine.txt')).toBe('mine');
    expect([...after.readBytes('Work:Blob.bin')]).toEqual([0, 1, 2, 255]);
  });
});

describe('IndexedDbStore', () => {
  it('keeps keys across openings, one database per machine', async () => {
    const factory = new IDBFactory();
    const one = await IndexedDbStore.open(databaseName('one'), factory);
    await one.write([
      ['bos:a', '1'],
      ['bos:b', '2'],
    ]);
    await one.write([['bos:a', null]]);
    one.close();

    const again = await IndexedDbStore.open(databaseName('one'), factory);
    expect(Object.fromEntries(await again.load())).toEqual({ 'bos:b': '2' });
    const other = await IndexedDbStore.open(databaseName('two'), factory);
    expect((await other.load()).size).toBe(0);
  });

  it('serves a CachedBackend with a filesystem', async () => {
    const factory = new IDBFactory();
    const backend = await CachedBackend.open(await IndexedDbStore.open('m', factory));
    createFileSystem(backend).writeFile('Work:Note', 'kept');
    await backend.flush();
    const fs = createFileSystem(await CachedBackend.open(await IndexedDbStore.open('m', factory)));
    expect(fs.readFile('Work:Note')).toBe('kept');
  });
});

describe('machine names', () => {
  it('reads the machine from the address, in lower case', () => {
    expect(machineFromSearch('')).toEqual({ name: DEFAULT_MACHINE, problem: null });
    expect(machineFromSearch('?machine=Amiga2')).toEqual({ name: 'amiga2', problem: null });
    expect(machineFromSearch('?x=1&machine=lab-3')).toEqual({ name: 'lab-3', problem: null });
  });

  it('falls back to the default machine for a bad name, and says why', () => {
    for (const bad of ['?machine=', '?machine=-x', '?machine=a b', '?machine=über', `?machine=${'a'.repeat(33)}`]) {
      const { name, problem } = machineFromSearch(bad);
      expect(name).toBe(DEFAULT_MACHINE);
      expect(problem).toBeTruthy();
    }
  });

  it('says what is wrong with a name', () => {
    expect(machineNameProblem('amiga')).toBeNull();
    expect(machineNameProblem('9-lives')).toBeNull();
    expect(machineNameProblem('')).toMatch(/needs a name/);
    expect(machineNameProblem('A')).toMatch(/lower-case/);
  });
});

describe('a name for another machine', () => {
  it('counts up from the busy one, past the names that are taken', () => {
    expect(suggestMachineName('default', [])).toBe('default-2');
    expect(suggestMachineName('default', ['default', 'default-2', 'default-3'])).toBe('default-4');
    expect(suggestMachineName('lab-2', ['lab-3'])).toBe('lab-4');
    expect(suggestMachineName('9', [])).toBe('9-2');
  });

  it('stays a good name when the busy one is as long as a name can be', () => {
    const long = 'a'.repeat(32);
    const name = suggestMachineName(long, []);
    expect(name).toBe(`${'a'.repeat(30)}-2`);
    expect(machineNameProblem(name)).toBeNull();
    const cut = suggestMachineName(`${'a'.repeat(29)}-b`, []);
    expect(cut).toBe(`${'a'.repeat(29)}-2`); // cut to fit, without a dash left at the end
    expect(machineNameProblem(cut)).toBeNull();
  });

  it('builds the address of this page for a machine, keeping the rest', () => {
    expect(machineAddress('https://x.io/browser-os/', 'lab')).toBe('https://x.io/browser-os/?machine=lab');
    expect(machineAddress('https://x.io/?machine=a&debug=1#top', 'b-2')).toBe('https://x.io/?machine=b-2&debug=1#top');
    expect(machineAddress('https://x.io/?machine=lab', DEFAULT_MACHINE)).toBe('https://x.io/');
  });

  it('goes between the hypervisor and the machines', () => {
    expect(wantsHypervisor('?hypervisor')).toBe(true);
    expect(wantsHypervisor('?machine=lab')).toBe(false);
    expect(hypervisorAddress('https://x.io/os/?machine=lab#a')).toBe('https://x.io/os/?hypervisor#a');
    expect(machinePageAddress('https://x.io/os/?hypervisor', 'lab')).toBe('https://x.io/os/?machine=lab');
    expect(machinePageAddress('https://x.io/os/?hypervisor', DEFAULT_MACHINE)).toBe('https://x.io/os/');
  });

  it('knows when the hypervisor asks a machine to show itself', () => {
    expect(asksToShow({ type: 'show', machine: 'lab' }, 'lab')).toBe(true);
    expect(asksToShow({ type: 'show', machine: 'lab' }, 'default')).toBe(false);
    expect(asksToShow({ type: 'eval', machine: 'lab' }, 'lab')).toBe(false);
    expect(asksToShow('show lab', 'lab')).toBe(false);
    expect(asksToShow(null, 'lab')).toBe(false);
  });

  it('reads machine names from databases and locks', () => {
    expect(machineOfDatabase('bos-machine-lab')).toBe('lab');
    expect(machineOfDatabase('bos-machine-Bad Name')).toBeNull();
    expect(machineOfDatabase('something-else')).toBeNull();
    expect(machineOfLock('bos:machine:default')).toBe('default');
    expect(machineOfLock('other')).toBeNull();
  });
});

describe('openMachineStore', () => {
  const legacyWith = (entries: Record<string, string>) => {
    const storage = new FakeStorage();
    for (const [k, v] of Object.entries(entries)) storage.setItem(k, v);
    return storage;
  };

  it('moves the old localStorage keys into the default machine, and only Browser OS keys', async () => {
    const legacy = legacyWith({ 'bos:fs:Work:meta': 'm', 'bos:sound': 's', theme: 'dark' });
    const store = new FakeStore();
    const { backend, migrated } = await openMachineStore(DEFAULT_MACHINE, store, legacy);
    expect(migrated).toBe(2);
    expect(backend.get('bos:fs:Work:meta')).toBe('m');
    expect(Object.fromEntries(store.data)).toEqual({ 'bos:fs:Work:meta': 'm', 'bos:sound': 's' });
    expect(legacy.length).toBe(1);
    expect(legacy.getItem('theme')).toBe('dark');
  });

  it('moves nothing into another machine, or into one that has keys already', async () => {
    const legacy = legacyWith({ 'bos:sound': 's' });
    expect((await openMachineStore('other', new FakeStore(), legacy)).migrated).toBe(0);
    expect((await openMachineStore(DEFAULT_MACHINE, new FakeStore({ 'bos:ai': 'x' }), legacy)).migrated).toBe(0);
    expect(legacy.getItem('bos:sound')).toBe('s');
  });

  it('leaves the old keys where they are when the new store refuses them', async () => {
    const legacy = legacyWith({ 'bos:sound': 's' });
    const store = new FakeStore();
    store.refuse = true;
    const { migrated } = await openMachineStore(DEFAULT_MACHINE, store, legacy);
    expect(migrated).toBe(0);
    expect(legacy.getItem('bos:sound')).toBe('s');
  });

  it('carries the disks of an older version over whole', async () => {
    const legacy = new FakeStorage();
    // The old layout: the filesystem straight on localStorage.
    const { LocalStorageBackend } = await import('../src/storage/backend');
    const old = createFileSystem(new LocalStorageBackend(legacy));
    old.writeFile('Work:Mine.txt', 'mine');
    old.remove('Work:ReadMe');

    const { backend } = await openMachineStore(DEFAULT_MACHINE, new FakeStore(), legacy);
    const fs = createFileSystem(backend);
    expect(fs.readFile('Work:Mine.txt')).toBe('mine');
    expect(fs.exists('Work:ReadMe')).toBe(false); // not seeded again
    expect(legacy.length).toBe(0);
  });
});
