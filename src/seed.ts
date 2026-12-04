import { resolvePath, type FileSystem } from './fs';
import type { StorageBackend } from './storage/backend';

/** The script every new Shell runs when it opens. */
export const STARTUP_SEQUENCE = 'System:S/Startup-Sequence';

/** What a new disk holds. A string is a file's contents; null makes a directory. */
const SEED: Record<string, Record<string, string | null>> = {
  System: {
    Prefs: null,
    'S/Startup-Sequence': [
      '; Runs every time a Shell opens.',
      '; Add a line with:  echo "echo hello" >>System:S/Startup-Sequence',
      'echo "Browser OS 0.1"',
      'echo "Type *"help*" for a list of commands."',
      '',
    ].join('\n'),
  },
  Work: {
    Projects: null,
    Downloads: null,
    ReadMe: [
      'Welcome to Browser OS.',
      '',
      'Your files live in this browser, on this device only.',
      'System: and Work: are kept between visits. RAM: is emptied on reload.',
      '',
      'Things to try:',
      '  dir                        show what is here',
      '  cd Projects                go into a directory, "cd /" goes back up',
      '  makedir Demo               create a directory',
      '  echo "some text" >Notes    create a file',
      '  type Notes                 show a file',
      '  delete Notes               delete it again',
      '  info                       show the disks and their free space',
      '',
    ].join('\n'),
  },
};

/**
 * Fills each standard volume once, the first time it is seen empty.
 * A marker in `backend` records that, so deleting the seeded files does not bring them back.
 */
export function seedVolumes(fs: FileSystem, backend: StorageBackend): void {
  for (const [volume, entries] of Object.entries(SEED)) {
    const marker = `bos:seeded:${volume.toLowerCase()}`;
    if (backend.get(marker) !== null) continue;
    if (fs.readDir(`${volume}:`).length === 0) {
      for (const [path, content] of Object.entries(entries)) {
        const full = `${volume}:${path}`;
        if (content === null) {
          fs.makeDir(full, { parents: true });
        } else {
          fs.makeDir(resolvePath('/', full), { parents: true }); // the file's directory
          fs.writeFile(full, content);
        }
      }
    }
    backend.set(marker, '1');
  }
}
