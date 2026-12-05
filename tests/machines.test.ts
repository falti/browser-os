import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createFileSystem } from '../src/boot';
import { CachedBackend } from '../src/storage/cached';
import { IndexedDbStore } from '../src/storage/indexeddb';
import { databaseName } from '../src/storage/machine';
import {
  cloneMachine,
  createMachine,
  deleteMachine,
  exportMachine,
  listMachines,
  MachineError,
  machineSize,
  parseMachineFile,
  readMachine,
  renameMachine,
} from '../src/storage/machines';

/** A browser with machines whose Work: disk holds a file of its own. */
async function browserWith(...names: string[]): Promise<IDBFactory> {
  const factory = new IDBFactory();
  for (const name of names) {
    const store = await IndexedDbStore.open(databaseName(name), factory);
    const backend = await CachedBackend.open(store);
    createFileSystem(backend).writeFile('Work:Name.txt', name);
    await backend.flush();
    store.close();
  }
  return factory;
}

const fileOf = async (factory: IDBFactory, name: string) => {
  const store = await IndexedDbStore.open(databaseName(name), factory);
  const text = createFileSystem(await CachedBackend.open(store)).readFile('Work:Name.txt');
  store.close();
  return text;
};

describe('machines', () => {
  it('lists the machines that have a database, and nothing else', async () => {
    const factory = await browserWith('lab', 'default');
    await new Promise((resolve) => (factory.open('somebody-else').onsuccess = resolve));
    expect(await listMachines(factory)).toEqual(['default', 'lab']);
  });

  it('reads a machine and tells its size', async () => {
    const factory = await browserWith('lab');
    const data = await readMachine('lab', factory);
    expect([...data.keys()].some((k) => k.startsWith('bos:fs:work:'))).toBe(true);
    expect(machineSize(data)).toBeGreaterThan(1000);
    await expect(readMachine('ghost', factory)).rejects.toThrow(/no machine "ghost"/);
  });

  it('clones a machine, its disks and all', async () => {
    const factory = await browserWith('lab');
    await cloneMachine('lab', 'lab-2', factory);
    expect(await listMachines(factory)).toEqual(['lab', 'lab-2']);
    expect(await fileOf(factory, 'lab-2')).toBe('lab');
  });

  it('refuses a name that is taken or not a name', async () => {
    const factory = await browserWith('lab', 'other');
    await expect(cloneMachine('lab', 'other', factory)).rejects.toMatchObject({ code: 'exists' });
    await expect(createMachine('Bad Name', new Map(), factory)).rejects.toMatchObject({ code: 'bad-name' });
  });

  it('renames and deletes', async () => {
    const factory = await browserWith('lab');
    await renameMachine('lab', 'bench', factory);
    expect(await listMachines(factory)).toEqual(['bench']);
    expect(await fileOf(factory, 'bench')).toBe('lab');
    await deleteMachine('bench', factory);
    expect(await listMachines(factory)).toEqual([]);
  });

  it('will not delete a machine a tab has open', async () => {
    const factory = await browserWith('lab');
    const open = await IndexedDbStore.open(databaseName('lab'), factory);
    await expect(deleteMachine('lab', factory)).rejects.toMatchObject({ code: 'blocked' });
    open.close();
  });
});

describe('machine files', () => {
  it('carry a machine to another name and back whole', async () => {
    const factory = await browserWith('lab');
    const text = exportMachine('lab', await readMachine('lab', factory), Date.UTC(2026, 11, 5));
    expect(JSON.parse(text)).toMatchObject({ format: 'browser-os-machine', version: 1, machine: 'lab', exported: '2026-12-05T00:00:00.000Z' });
    const { machine, data } = parseMachineFile(text);
    expect(machine).toBe('lab');
    await createMachine('imported', data, factory);
    expect(await fileOf(factory, 'imported')).toBe('lab');
  });

  it('refuse what is not a machine file', () => {
    const file = (keys: unknown, extra = {}) => JSON.stringify({ format: 'browser-os-machine', version: 1, machine: 'x', keys, ...extra });
    const bad = [
      'not json',
      '[]',
      JSON.stringify({ format: 'something', version: 1, keys: {} }),
      file({}, { version: 2 }),
      file(null),
      file(['bos:a']),
      file({ 'other:key': 'v' }),
      file({ 'bos:a': 1 }),
      file({ [`bos:${'x'.repeat(300)}`]: 'v' }),
    ];
    for (const text of bad) expect(() => parseMachineFile(text)).toThrow(MachineError);
  });

  it('take no name that is not a good one', () => {
    const text = JSON.stringify({ format: 'browser-os-machine', version: 1, machine: '../evil', keys: { 'bos:a': 'b' } });
    expect(parseMachineFile(text)).toEqual({ machine: null, data: new Map([['bos:a', 'b']]) });
  });
});
