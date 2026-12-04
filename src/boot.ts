import { FileSystem, Volume } from './fs';
import { LocalStorageBackend, MemoryBackend, type StorageBackend } from './storage/backend';

const KB = 1024;
const MB = 1024 * KB;

/**
 * The standard disks. System: and Work: persist; RAM: is lost on reload.
 * The persistent capacities add up to less than localStorage's usual 5 MB.
 */
export function createFileSystem(persistent: StorageBackend = new LocalStorageBackend()): FileSystem {
  return new FileSystem([
    new Volume('System', persistent, { capacity: 512 * KB }),
    new Volume('Work', persistent, { capacity: 2 * MB }),
    new Volume('RAM', new MemoryBackend(), { capacity: 1 * MB }),
  ]);
}
