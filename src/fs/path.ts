import { FsError } from './errors';

/**
 * AmigaDOS-style paths.
 *
 *   Work:Projects/Notes.txt   absolute, on volume "Work"
 *   :Projects                 from the root of the current volume
 *   Projects/Notes.txt        relative to the current directory
 *   /                         parent of the current directory
 *   //Music                   two levels up, then "Music"
 *   Projects//Music           an empty component also means "parent"
 *
 * A trailing slash after a name is ignored. Going up from a root stays at the root.
 */
export interface ParsedPath {
  volume: string;
  parts: string[];
}

export function parsePath(input: string, cwd?: string): ParsedPath {
  const colon = input.indexOf(':');
  let volume: string;
  let parts: string[];
  let rest: string;

  if (colon > 0) {
    volume = input.slice(0, colon);
    parts = [];
    rest = input.slice(colon + 1);
  } else {
    if (cwd === undefined) throw new FsError('invalid-path', input);
    const base = parsePath(cwd);
    volume = base.volume;
    parts = colon === 0 ? [] : base.parts;
    rest = colon === 0 ? input.slice(1) : input;
  }
  if (rest.includes(':')) throw new FsError('invalid-path', input);

  const segments = rest.split('/');
  // "a/" names a; "/" is one parent step; "" is the current directory.
  if (segments[segments.length - 1] === '') segments.pop();
  for (const segment of segments) {
    if (segment === '') parts.pop();
    else parts.push(segment);
  }
  return { volume, parts };
}

export function formatPath({ volume, parts }: ParsedPath): string {
  return `${volume}:${parts.join('/')}`;
}

/** Turns any path into an absolute one. `cwd` must be absolute and is needed for relative input. */
export function resolvePath(input: string, cwd?: string): string {
  return formatPath(parsePath(input, cwd));
}

/** True when `path` is `dir` itself or lies below it. Both must be absolute. */
export function isInside(path: string, dir: string): boolean {
  const p = parsePath(path);
  const d = parsePath(dir);
  const same = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase();
  return same(d.volume, p.volume) && d.parts.every((part, i) => same(part, p.parts[i]));
}
