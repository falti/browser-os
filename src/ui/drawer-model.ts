import { FsError, formatPath, isInside, parsePath, type FileSystem } from '../fs';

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

/** True for the name of a program: a file `run` can start, told by its ending ".js" or ".wasm". */
export function isProgram(name: string): boolean {
  return /.\.(js|wasm)$/i.test(name);
}

/** True for the name of a recording that a double click plays: an 8SVX or a WAV file, by its ending. */
export function isSound(name: string): boolean {
  return /.\.(8svx|iff|wav)$/i.test(name);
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
  /** Make a copy beside the original, under a new name (see duplicate()). */
  | { kind: 'duplicate' }
  /** `to` is the path the file or drawer gets. */
  | { kind: 'move' | 'copy'; to: string };

/**
 * Decides what dropping `source` on the drawer `drawer` means, as on the Amiga: within a
 * disk the thing moves, onto another disk it is copied. Dropping it where it is does nothing.
 * With `copy` (the user held the copy key) it is copied in every case, and dropped where it
 * is, it is duplicated.
 */
export function dropAction(source: string, drawer: string, copy = false): DropAction {
  const home = parentPath(source);
  if (home === null) return { kind: 'refuse', why: 'A disk cannot be put into a drawer' };
  if (isInside(drawer, source)) return { kind: 'refuse', why: 'A drawer cannot be put into itself' };
  if (samePath(home, drawer)) return copy ? { kind: 'duplicate' } : { kind: 'none' };
  const sameDisk = parsePath(source).volume.toLowerCase() === parsePath(drawer).volume.toLowerCase();
  return { kind: sameDisk && !copy ? 'move' : 'copy', to: childPath(drawer, baseName(source)) };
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

/**
 * Copies a file or drawer, with what is in it, beside the original and returns the copy's
 * path. The copy is called "Copy of <name>", with a number if that is taken too.
 */
export function duplicate(fs: FileSystem, path: string): string {
  const home = parentPath(path);
  if (home === null) throw new FsError('in-use', baseName(path));
  const taken = fs.readDir(home).map((entry) => entry.name);
  const to = childPath(home, freeName(taken, `Copy of ${baseName(path)}`));
  fs.copy(path, to, { recursive: true });
  return to;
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
