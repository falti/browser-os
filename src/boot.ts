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
