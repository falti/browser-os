import { STORAGE_PREFIX } from './backend';
import { CachedBackend, type AsyncStore } from './cached';

/**
 * Machines. Browser OS can run several separate machines in one browser, each with its own
 * disks, windows and settings, chosen by the page's address: `?machine=amiga2`. Without one
 * it is the machine `default`. Each machine keeps its keys in an IndexedDB database of its
 * own (`databaseName()`), and runs in one tab at a time (`machineLock()`).
 */

export const DEFAULT_MACHINE = 'default';

/** Lower-case letters, digits and dashes, starting with a letter or digit, at most 32 long. */
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** What is wrong with a machine name, or null when it is a good one. */
export function machineNameProblem(name: string): string | null {
  if (name === '') return 'A machine needs a name';
  if (name.length > 32) return 'A machine name has at most 32 characters';
  if (!NAME.test(name)) return 'A machine name has lower-case letters, digits and dashes, and starts with a letter or digit';
  return null;
}

/**
 * The machine a page address asks for (`location.search`). The name is taken in lower case;
 * none, or one that is not a good name, means the default machine, and `problem` says why.
 */
export function machineFromSearch(search: string): { name: string; problem: string | null } {
  const asked = new URLSearchParams(search).get('machine');
  if (asked === null) return { name: DEFAULT_MACHINE, problem: null };
  const name = asked.trim().toLowerCase();
  const problem = machineNameProblem(name);
  return problem ? { name: DEFAULT_MACHINE, problem: `${problem}; "${asked}" ignored` } : { name, problem: null };
}

/** The IndexedDB database of a machine. */
export const databaseName = (machine: string) => `bos-machine-${machine}`;

/** The name of the Web Lock a machine's tab holds while it runs. */
export const lockName = (machine: string) => `bos:machine:${machine}`;

/**
 * Opens a machine's store: everything in it, in memory. The first time the default machine
 * starts on IndexedDB, it takes over what older versions kept in `legacy` (localStorage):
 * every `bos:` key is copied and, once written, removed there. Returns the backend and how
 * many keys were taken over.
 */
export async function openMachineStore(
  machine: string,
  store: AsyncStore,
  legacy: Storage | null,
  onError: (error: unknown) => void = () => {},
): Promise<{ backend: CachedBackend; migrated: number }> {
  const backend = await CachedBackend.open(store, onError);
  let migrated = 0;
  if (machine === DEFAULT_MACHINE && legacy && backend.keys(STORAGE_PREFIX).length === 0) {
    const keys = legacyKeys(legacy);
    for (const key of keys) {
      const value = legacy.getItem(key);
      if (value !== null) backend.set(key, value);
    }
    await backend.flush();
    // Only what really arrived is removed from the old place.
    if (!backend.busy) {
      for (const key of keys) legacy.removeItem(key);
      migrated = keys.length;
    }
  }
  return { backend, migrated };
}

function legacyKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  return keys;
}
