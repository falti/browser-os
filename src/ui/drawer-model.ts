import { formatPath, isInside, parsePath, type FileSystem } from '../fs';

/** What a drawer window shows for one thing in the drawer. */
export interface DrawerEntry {
  name: string;
  /** Absolute path. */
  path: string;
  kind: 'drawer' | 'file';
}

/** The path of `name` inside the drawer `dir`. The name is taken as it is, never as a path. */
export function childPath(dir: string, name: string): string {
  const { volume, parts } = parsePath(dir);
  return formatPath({ volume, parts: [...parts, name] });
}

/** The drawer a path lies in, or null for the root of a disk. */
export function parentPath(path: string): string | null {
  const { volume, parts } = parsePath(path);
  return parts.length ? formatPath({ volume, parts: parts.slice(0, -1) }) : null;
}

/** The last name of a path; for the root of a disk, the disk's name with its colon. */
export function baseName(path: string): string {
  const { volume, parts } = parsePath(path);
  return parts[parts.length - 1] ?? `${volume}:`;
}

/** True when both absolute paths name the same thing; upper and lower case do not matter. */
export function samePath(a: string, b: string): boolean {
  return formatPath(parsePath(a)).toLowerCase() === formatPath(parsePath(b)).toLowerCase();
}

/** Why a typed name cannot be used, or null when it can be handed to the filesystem. */
export function nameProblem(name: string): string | null {
  if (name.trim() === '') return 'Enter a name';
  if (/[/:]/.test(name)) return 'A name cannot contain "/" or ":"';
  return null;
}

/** The contents of a drawer: drawers first, then files, each group sorted by name. */
export function listDrawer(fs: FileSystem, path: string): DrawerEntry[] {
  const entries = fs.readDir(path).map((stat): DrawerEntry => ({
    name: stat.name,
    path: childPath(path, stat.name),
    kind: stat.type === 'dir' ? 'drawer' : 'file',
  }));
  return [...entries.filter((e) => e.kind === 'drawer'), ...entries.filter((e) => e.kind === 'file')];
}

/** What dropping an icon on a drawer does. */
export type DropAction =
  | { kind: 'none' }
  | { kind: 'refuse'; why: string }
  /** `to` is the path the file or drawer gets. */
  | { kind: 'move' | 'copy'; to: string };

/**
 * Decides what dropping `source` on the drawer `drawer` means, as on the Amiga: within a
 * disk the thing moves, onto another disk it is copied. Dropping it where it is does nothing.
 */
export function dropAction(source: string, drawer: string): DropAction {
  const home = parentPath(source);
  if (home === null) return { kind: 'refuse', why: 'A disk cannot be put into a drawer' };
  if (isInside(drawer, source)) return { kind: 'refuse', why: 'A drawer cannot be put into itself' };
  if (samePath(home, drawer)) return { kind: 'none' };
  const sameDisk = parsePath(source).volume.toLowerCase() === parsePath(drawer).volume.toLowerCase();
  return { kind: sameDisk ? 'move' : 'copy', to: childPath(drawer, baseName(source)) };
}

/** Where `path` is after `from` was moved or renamed to `to`; unchanged if it was not inside. */
export function movedPath(path: string, from: string, to: string): string {
  if (!isInside(path, from)) return path;
  const target = parsePath(to);
  const below = parsePath(path).parts.slice(parsePath(from).parts.length);
  return formatPath({ volume: target.volume, parts: [...target.parts, ...below] });
}

/**
 * The paths of a group that have to be handled themselves: without doubles, and without what
 * lies inside another path of the group, which travels with that one anyway.
 */
export function topLevel(paths: string[]): string[] {
  const unique = paths.filter((path, i) => paths.findIndex((other) => samePath(other, path)) === i);
  return unique.filter((path) => !unique.some((other) => !samePath(other, path) && isInside(path, other)));
}
