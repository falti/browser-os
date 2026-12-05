import type { AsyncStore, Change } from './cached';

/** The object store inside each machine's database: keys and values, both strings. */
const STORE = 'keys';

/** Wraps an IndexedDB request in a promise. */
function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

/** Opens (and on first use creates) the database `name`. */
function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  const request = factory.open(name, 1);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
  };
  return done(request);
}

/**
 * One IndexedDB database as an `AsyncStore`. Each machine has a database of its own, so its
 * keys are the same as they would be with a machine alone: `bos:fs:Work:i:1` and so on.
 */
export class IndexedDbStore implements AsyncStore {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(name: string, factory: IDBFactory = globalThis.indexedDB): Promise<IndexedDbStore> {
    if (!factory) throw new Error('This browser has no IndexedDB');
    return new IndexedDbStore(await openDatabase(factory, name));
  }

  async load(): Promise<Map<string, string>> {
    const store = this.db.transaction(STORE, 'readonly').objectStore(STORE);
    const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
    const data = new Map<string, string>();
    keys.forEach((key, i) => {
      const value: unknown = values[i];
      if (typeof key === 'string' && typeof value === 'string') data.set(key, value);
    });
    return data;
  }

  write(changes: Change[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      for (const [key, value] of changes) {
        if (value === null) store.delete(key);
        else store.put(value, key);
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB write failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted'));
    });
  }

  close(): void {
    this.db.close();
  }
}
