import { FsError, parsePath, type FileSystem } from '../fs';
import { baseName, childPath, listDrawer, type DrawerEntry } from './drawer-model';

/** As on the Amiga, every disk keeps its own trash in a drawer of this name at its root. */
export const TRASH_NAME = 'Trashcan';

/**
 * What the desktop Trashcan and its window carry as `data-drop-path`. It is not a path (it
 * has no colon): a drop there goes to the trash drawer of the disk the icon came from.
 */
export const TRASH_TARGET = 'Trashcan';

const isTrashName = (name: string | undefined) => name?.toLowerCase() === TRASH_NAME.toLowerCase();

/** The trash drawer of the disk `path` is on. */
export function trashDrawer(path: string): string {
  return `${parsePath(path).volume}:${TRASH_NAME}`;
}

/** True for the trash drawer of a disk itself. */
export function isTrashDrawer(path: string): boolean {
  const { parts } = parsePath(path);
  return parts.length === 1 && isTrashName(parts[0]);
}

/** True for anything that lies in a trash drawer. */
export function isInTrash(path: string): boolean {
  const { parts } = parsePath(path);
  return parts.length > 1 && isTrashName(parts[0]);
}

/**
 * `name` if no entry of `taken` has it (in any case), else the name with the lowest free
 * number: "Notes.txt" becomes "Notes 2.txt", then "Notes 3.txt".
 */
export function freeName(taken: string[], name: string): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; ; n++) {
    const candidate = `${stem} ${n}${extension}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

const hasTrash = (fs: FileSystem, drawer: string) => fs.exists(drawer) && fs.stat(drawer).type === 'dir';

/** Everything in the trash drawers of all disks. */
export function listTrash(fs: FileSystem): DrawerEntry[] {
  return fs
    .volumes()
    .map((volume) => trashDrawer(`${volume.name}:`))
    .filter((drawer) => hasTrash(fs, drawer))
    .flatMap((drawer) => listDrawer(fs, drawer));
}

/**
 * Moves a file or drawer into the trash drawer of its disk, which is made if it is missing,
 * and returns the new path. If the trash holds something of that name already, the newcomer
 * gets a number. Returns null for what is in the trash already; a trash drawer itself and
 * the root of a disk cannot be thrown away.
 */
export function moveToTrash(fs: FileSystem, path: string): string | null {
  if (parsePath(path).parts.length === 0 || isTrashDrawer(path)) throw new FsError('in-use', baseName(path));
  if (isInTrash(path)) return null;
  fs.stat(path); // a missing file should fail before a trash drawer is made for it
  const drawer = trashDrawer(path);
  fs.makeDir(drawer, { parents: true });
  const taken = fs.readDir(drawer).map((entry) => entry.name);
  const to = childPath(drawer, freeName(taken, baseName(path)));
  fs.rename(path, to);
  return to;
}

/** Deletes everything in all trash drawers for good and returns how many things that were. */
export function emptyTrash(fs: FileSystem): number {
  const entries = listTrash(fs);
  for (const entry of entries) fs.remove(entry.path, { recursive: true });
  return entries.length;
}
