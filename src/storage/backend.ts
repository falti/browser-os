/** Everything Browser OS keeps in a store has a key that starts like this. */
export const STORAGE_PREFIX = 'bos:';

/** A synchronous string key-value store. The filesystem only ever talks to this. */
export interface StorageBackend {
  get(key: string): string | null;
  /** Throws StorageFullError when the store has no room left. */
  set(key: string, value: string): void;
  remove(key: string): void;
  /** All keys that start with `prefix`. */
  keys(prefix: string): string[];
}

export class StorageFullError extends Error {
  constructor() {
    super('Storage is full');
    this.name = 'StorageFullError';
  }
}

/** Lives only as long as the page. Used for RAM: and for tests. */
export class MemoryBackend implements StorageBackend {
  private readonly data = new Map<string, string>();

  get(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.data.set(key, value);
  }

  remove(key: string): void {
    this.data.delete(key);
  }

  keys(prefix: string): string[] {
    return [...this.data.keys()].filter((k) => k.startsWith(prefix));
  }
}

/** Persists in the browser's localStorage (about 5 MB per origin, shared by all tabs). */
export class LocalStorageBackend implements StorageBackend {
  constructor(private readonly storage: Storage = globalThis.localStorage) {}

  get(key: string): string | null {
    return this.storage.getItem(key);
  }

  set(key: string, value: string): void {
    try {
      this.storage.setItem(key, value);
    } catch (e) {
      if (
        e instanceof DOMException &&
        (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED')
      ) {
        throw new StorageFullError();
      }
      throw e;
    }
  }

  remove(key: string): void {
    this.storage.removeItem(key);
  }

  keys(prefix: string): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const k = this.storage.key(i);
      if (k !== null && k.startsWith(prefix)) out.push(k);
    }
    return out;
  }
}
