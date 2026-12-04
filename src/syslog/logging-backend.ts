import type { StorageBackend } from '../storage/backend';
import type { SysLog } from './syslog';

/**
 * Wraps a storage backend and reports every write and removal to the system log, at debug
 * level: this is what really reaches localStorage. Reads are not reported; the filesystem
 * caches nothing, so there would be little else in the log.
 */
export class LoggingBackend implements StorageBackend {
  constructor(
    private readonly inner: StorageBackend,
    private readonly log: SysLog,
  ) {}

  get(key: string): string | null {
    return this.inner.get(key);
  }

  set(key: string, value: string): void {
    try {
      this.inner.set(key, value);
    } catch (e) {
      this.log.error('storage', `set ${key} (${value.length} chars) failed: ${e instanceof Error ? e.message : e}`);
      throw e;
    }
    this.log.debug('storage', `set ${key} (${value.length} chars)`);
  }

  remove(key: string): void {
    this.inner.remove(key);
    this.log.debug('storage', `remove ${key}`);
  }

  keys(prefix: string): string[] {
    return this.inner.keys(prefix);
  }
}
