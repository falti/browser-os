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

/**
 * A name for a new machine, after the one that is busy: `default` gives `default-2`, `lab-2`
 * gives `lab-3`, and so on, skipping every name in `taken` (machines that run or exist).
 */
export function suggestMachineName(current: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const match = /^(.*?)-(\d+)$/.exec(current);
  const base = match && match[1] ? match[1] : current;
  for (let n = match ? Number(match[2]) + 1 : 2; ; n++) {
    const suffix = `-${n}`;
    const name = base.slice(0, 32 - suffix.length).replace(/-+$/, '') + suffix;
    if (!used.has(name) && machineNameProblem(name) === null) return name;
  }
}

/**
 * The address of this page for the machine `name`: `href` with its `machine` parameter set
 * (or taken away for the default machine), everything else kept.
 */
export function machineAddress(href: string, name: string): string {
  const url = new URL(href);
  if (name === DEFAULT_MACHINE) url.searchParams.delete('machine');
  else url.searchParams.set('machine', name);
  return url.toString();
}

/** Whether the page's address asks for the hypervisor (`?hypervisor`) instead of a machine. */
export function wantsHypervisor(search: string): boolean {
  return new URLSearchParams(search).has('hypervisor');
}

/** The address of the page of a machine, from any address of this page (the hypervisor's too). */
export function machinePageAddress(href: string, name: string): string {
  const url = new URL(href);
  url.searchParams.delete('hypervisor');
  return machineAddress(url.toString(), name);
}

/** The address of the hypervisor, from any address of this page. */
export function hypervisorAddress(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('machine');
  url.searchParams.set('hypervisor', '');
  return url.toString().replace(/hypervisor=(?=&|#|$)/, 'hypervisor');
}

/** The machine a database belongs to, or null for a database that is not a machine's. */
export function machineOfDatabase(database: string): string | null {
  const prefix = 'bos-machine-';
  if (!database.startsWith(prefix)) return null;
  const name = database.slice(prefix.length);
  return machineNameProblem(name) === null ? name : null;
}

/** The machine whose lock this is, or null. */
export function machineOfLock(lock: string): string | null {
  const prefix = 'bos:machine:';
  if (!lock.startsWith(prefix)) return null;
  const name = lock.slice(prefix.length);
  return machineNameProblem(name) === null ? name : null;
}

/** Where the hypervisor asks a machine's tab to draw attention to itself: `{ type: 'show', machine }`. */
export const ATTENTION_CHANNEL = 'bos-machines';

/** Whether a message on that channel asks `machine` to show itself. Anything else is ignored. */
export function asksToShow(data: unknown, machine: string): boolean {
  return typeof data === 'object' && data !== null && (data as Record<string, unknown>).type === 'show' && (data as Record<string, unknown>).machine === machine;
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
