import { STORAGE_PREFIX } from './backend';
import { IndexedDbStore } from './indexeddb';
import { databaseName, machineNameProblem, machineOfDatabase } from './machine';

/**
 * The machines of this browser as a whole, for the hypervisor: listing, reading, creating,
 * cloning, deleting, and a machine as one file. Works on IndexedDB through an `IDBFactory`,
 * so the tests run it on fake-indexeddb. Whether a machine runs is not known here (that is
 * the Web Locks' business); the caller refuses what must not happen to a running machine.
 */

export type MachineErrorCode = 'exists' | 'missing' | 'bad-name' | 'bad-file' | 'blocked';

export class MachineError extends Error {
  constructor(
    readonly code: MachineErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MachineError';
  }
}

/** A machine's keys and values. */
export type MachineData = Map<string, string>;

/** The names of the machines that have a database, in order. */
export async function listMachines(factory: IDBFactory = globalThis.indexedDB): Promise<string[]> {
  const names: string[] = [];
  for (const database of await factory.databases()) {
    const name = database.name === undefined ? null : machineOfDatabase(database.name);
    if (name) names.push(name);
  }
  return names.sort();
}

/** Everything a machine keeps, as far as it has been written. */
export async function readMachine(name: string, factory: IDBFactory = globalThis.indexedDB): Promise<MachineData> {
  if (!(await listMachines(factory)).includes(name)) throw new MachineError('missing', `There is no machine "${name}"`);
  const store = await IndexedDbStore.open(databaseName(name), factory);
  try {
    return await store.load();
  } finally {
    store.close();
  }
}

/** How much a machine keeps, in characters of keys and values: what its disks and settings take. */
export function machineSize(data: MachineData): number {
  let size = 0;
  for (const [key, value] of data) size += key.length + value.length;
  return size;
}

/** Makes the machine `name` with `data`, all in one batch. Refuses a name that is taken. */
export async function createMachine(name: string, data: MachineData, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
  const problem = machineNameProblem(name);
  if (problem) throw new MachineError('bad-name', problem);
  if ((await listMachines(factory)).includes(name)) throw new MachineError('exists', `There is a machine "${name}" already`);
  const store = await IndexedDbStore.open(databaseName(name), factory);
  try {
    await store.write([...data]);
  } finally {
    store.close();
  }
}

/** A copy of the machine `from` under the name `to`. */
export async function cloneMachine(from: string, to: string, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
  const data = await readMachine(from, factory);
  await createMachine(to, data, factory);
}

/**
 * Deletes a machine with all its disks. While a tab has it open this rejects with `blocked`,
 * but IndexedDB cannot take a deletion back: it happens once that tab closes. So the caller
 * must refuse a running machine before calling this.
 */
export function deleteMachine(name: string, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(databaseName(name));
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Could not delete'));
    request.onblocked = () => reject(new MachineError('blocked', `"${name}" is open in a tab; it is deleted when that tab closes`));
  });
}

/** Renames a machine: a copy under the new name, then the old one deleted. */
export async function renameMachine(from: string, to: string, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
  await cloneMachine(from, to, factory);
  await deleteMachine(from, factory);
}

/** What a machine file says it is. */
export const MACHINE_FILE_FORMAT = 'browser-os-machine';

/** The limits on a machine file: far above what a machine's disks hold, far below a browser's patience. */
export const MAX_FILE_KEYS = 200_000;
export const MAX_FILE_SIZE = 64 * 1024 * 1024;
const MAX_KEY = 256;

/** A machine as one file of JSON text: everything it keeps, as it was written last. */
export function exportMachine(name: string, data: MachineData, now = Date.now()): string {
  const keys: Record<string, string> = {};
  for (const [key, value] of [...data].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) keys[key] = value;
  return JSON.stringify({ format: MACHINE_FILE_FORMAT, version: 1, machine: name, exported: new Date(now).toISOString(), keys });
}

/**
 * Reads a machine file, which is untrusted: JSON of the form `exportMachine` writes, keys that
 * start with `bos:` and are not too long, text values, within the limits. `machine` is the
 * name it was exported under, or null when that is not a good name.
 */
export function parseMachineFile(text: string): { machine: string | null; data: MachineData } {
  if (text.length > MAX_FILE_SIZE * 2) throw new MachineError('bad-file', 'The file is too big for a machine');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new MachineError('bad-file', 'The file is not a Browser OS machine (not JSON)');
  }
  if (typeof value !== 'object' || value === null) throw new MachineError('bad-file', 'The file is not a Browser OS machine');
  const file = value as Record<string, unknown>;
  if (file.format !== MACHINE_FILE_FORMAT) throw new MachineError('bad-file', 'The file is not a Browser OS machine');
  if (file.version !== 1) throw new MachineError('bad-file', `Machine files of version ${String(file.version)} cannot be read`);
  const keys = file.keys;
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) throw new MachineError('bad-file', 'The file holds no keys');
  const data: MachineData = new Map();
  let size = 0;
  for (const [key, entry] of Object.entries(keys)) {
    if (!key.startsWith(STORAGE_PREFIX) || key.length > MAX_KEY) throw new MachineError('bad-file', `The file holds a key Browser OS does not use: ${key.slice(0, 40)}`);
    if (typeof entry !== 'string') throw new MachineError('bad-file', `The value of ${key.slice(0, 40)} is not text`);
    size += key.length + entry.length;
    if (data.size >= MAX_FILE_KEYS || size > MAX_FILE_SIZE) throw new MachineError('bad-file', 'The file holds more than a machine can');
    data.set(key, entry);
  }
  const machine = typeof file.machine === 'string' && machineNameProblem(file.machine) === null ? file.machine : null;
  return { machine, data };
}
