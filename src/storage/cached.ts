import type { StorageBackend } from './backend';

/** One change for a slow store: a key and its new value, or null when the key went. */
export type Change = readonly [key: string, value: string | null];

/**
 * A store that only answers later, such as IndexedDB. `CachedBackend` keeps all of it in
 * memory and hands it the changes in batches, in the order they were made.
 */
export interface AsyncStore {
  /** Everything in the store. */
  load(): Promise<Map<string, string>>;
  /** Writes a batch of changes, all or none. */
  write(changes: Change[]): Promise<void>;
}

/**
 * The synchronous `StorageBackend` the filesystem needs, on top of an `AsyncStore`: every
 * key is held in memory, read from there, and each change goes to the store a moment later,
 * gathered with the others made in the same moment into one batch. One machine runs in one
 * tab only, so nobody else writes to the store meanwhile and the copy in memory stays true.
 *
 * A write that the store refuses cannot be taken back any more: it is reported through
 * `onError`, the copy in memory keeps it, and the next batch tries again with everything
 * that has not been written yet.
 */
export class CachedBackend implements StorageBackend {
  /** Changes not written yet, by key: only the last change of a key matters. */
  private pending = new Map<string, string | null>();
  /** The batch being written, and what it resolves to. */
  private writing: Promise<void> | null = null;
  private scheduled = false;

  private constructor(
    private readonly data: Map<string, string>,
    private readonly store: AsyncStore,
    private readonly onError: (error: unknown) => void,
  ) {}

  /** Reads the whole store into memory. */
  static async open(store: AsyncStore, onError: (error: unknown) => void = () => {}): Promise<CachedBackend> {
    return new CachedBackend(await store.load(), store, onError);
  }

  get(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.data.set(key, value);
    this.change(key, value);
  }

  remove(key: string): void {
    if (!this.data.delete(key)) return;
    this.change(key, null);
  }

  keys(prefix: string): string[] {
    return [...this.data.keys()].filter((k) => k.startsWith(prefix));
  }

  /** True while changes are waiting to be written or being written. */
  get busy(): boolean {
    return this.pending.size > 0 || this.writing !== null;
  }

  /**
   * Resolves when every change made so far has been offered to the store. A change the store
   * refused is tried once more here; if it is refused again it stays waiting (and `busy`).
   */
  async flush(): Promise<void> {
    while (this.writing) await this.writing;
    if (this.pending.size === 0) return;
    this.writeBatch();
    while (this.writing) await this.writing;
  }

  private change(key: string, value: string | null): void {
    this.pending.set(key, value);
    if (this.scheduled) return;
    this.scheduled = true;
    // Everything one action changes (a file is several keys) goes out in one batch.
    setTimeout(() => {
      this.scheduled = false;
      if (!this.writing) this.writeBatch();
    }, 0);
  }

  private writeBatch(): void {
    if (this.pending.size === 0) return;
    const batch = this.pending;
    this.pending = new Map();
    this.writing = this.store
      .write([...batch])
      .catch((error: unknown) => {
        // Not written: put back what no later change has replaced, for the next batch.
        for (const [key, value] of batch) if (!this.pending.has(key)) this.pending.set(key, value);
        this.onError(error);
        // Do not try again at once: wait for the next change or flush.
        return 'failed' as const;
      })
      .then((outcome) => {
        this.writing = null;
        if (outcome !== 'failed' && this.pending.size > 0) this.writeBatch();
      });
  }
}
