import { describe, expect, it } from 'vitest';
import { FileSystem, FsError, Volume } from '../src/fs';
import { LocalStorageBackend, StorageFullError } from '../src/storage/backend';

/** A stand-in for window.localStorage with a quota counted in characters. */
class FakeStorage implements Storage {
  private readonly data = new Map<string, string>();
  constructor(private readonly quota = Infinity) {}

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
    let total = key.length + value.length;
    for (const [k, v] of this.data) if (k !== key) total += k.length + v.length;
    if (total > this.quota) throw new DOMException('quota', 'QuotaExceededError');
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
}

describe('LocalStorageBackend', () => {
  it('stores, lists by prefix and removes', () => {
    const backend = new LocalStorageBackend(new FakeStorage());
    backend.set('a:1', 'one');
    backend.set('a:2', 'two');
    backend.set('b:1', 'other');
    expect(backend.get('a:1')).toBe('one');
    expect(backend.get('missing')).toBeNull();
    expect(backend.keys('a:').sort()).toEqual(['a:1', 'a:2']);
    backend.remove('a:1');
    expect(backend.keys('a:')).toEqual(['a:2']);
  });

  it('turns the browser quota error into StorageFullError', () => {
    const backend = new LocalStorageBackend(new FakeStorage(10));
    expect(() => backend.set('key', 'x'.repeat(20))).toThrow(StorageFullError);
  });

  it('surfaces a full browser store as "Disk full" and keeps the file intact', () => {
    const backend = new LocalStorageBackend(new FakeStorage(2000));
    const fs = new FileSystem([new Volume('Work', backend, { capacity: 1_000_000 })]);
    fs.writeFile('Work:a', 'old');
    let error: unknown;
    try {
      fs.writeFile('Work:a', 'x'.repeat(5000));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FsError);
    expect((error as FsError).code).toBe('disk-full');
    expect(fs.readFile('Work:a')).toBe('old');
    expect(fs.stat('Work:a').size).toBe(3);
    expect(fs.volumes()[0]?.used).toBe(3);
  });
});
