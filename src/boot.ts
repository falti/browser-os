import { FileSystem, Volume } from './fs';
import { seedVolumes } from './seed';
import { LocalStorageBackend, MemoryBackend, type StorageBackend } from './storage/backend';
import { LoggingBackend, type SysLog } from './syslog';

const KB = 1024;
const MB = 1024 * KB;

/**
 * The standard disks. System: and Work: persist; RAM: is lost on reload.
 * A disk seen empty for the first time gets its starting files.
 * The persistent capacities add up to less than localStorage's usual 5 MB.
 * With a system log, the filesystem and RAM:'s storage report to it; to see what reaches
 * `persistent` as well, hand it in wrapped in a LoggingBackend.
 */
export function createFileSystem(persistent: StorageBackend = new LocalStorageBackend(), log?: SysLog): FileSystem {
  const ram = new MemoryBackend();
  const fs = new FileSystem(
    [
      new Volume('System', persistent, { capacity: 512 * KB }),
      new Volume('Work', persistent, { capacity: 2 * MB }),
      new Volume('RAM', log ? new LoggingBackend(ram, log) : ram, { capacity: 1 * MB }),
    ],
    log,
  );
  seedVolumes(fs, persistent);
  return fs;
}

/** Everything Browser OS keeps in a store has a key that starts like this. */
export const STORAGE_PREFIX = 'bos:';

/**
 * Back to factory defaults: removes everything Browser OS ever stored (the disks with all
 * their files, the marks that they were seeded, the remembered windows) and returns how many
 * keys that were. Keys of others in the same store are left alone. The running system is
 * without disks afterwards and must be started again; the next start seeds them afresh.
 */
export function factoryReset(persistent: StorageBackend, log?: SysLog): number {
  const keys = persistent.keys(STORAGE_PREFIX);
  log?.warn('boot', `Factory reset: removing ${keys.length} stored keys`);
  for (const key of keys) persistent.remove(key);
  return keys.length;
}
