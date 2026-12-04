import { FsError } from './errors';
import { formatPath, isInside, parsePath } from './path';
import type { SysLog } from '../syslog';
import type { Inode, NodeType, Volume } from './volume';

export interface Stat {
  name: string;
  type: NodeType;
  size: number;
  modified: number;
  protection: string;
  /** True for a file whose contents are not text. Absent otherwise. */
  binary?: true;
}

export interface VolumeInfo {
  name: string;
  capacity: number;
  used: number;
  free: number;
}

/**
 * The mounted volumes, addressed by absolute AmigaDOS paths ("Work:Projects/Notes.txt").
 * Names are case-insensitive but keep the case they were created with.
 * Callers with a current directory turn relative paths into absolute ones with resolvePath().
 *
 * Given a system log, it reports there every change, every file read and every such call
 * that fails. Looking around (stat, exists, readDir) is not reported.
 */
export class FileSystem {
  private readonly mounted = new Map<string, Volume>();

  constructor(
    volumes: Volume[] = [],
    private readonly log?: SysLog,
  ) {
    for (const v of volumes) this.mount(v);
  }

  mount(volume: Volume): void {
    const key = volume.name.toLowerCase();
    if (this.mounted.has(key)) throw new FsError('exists', volume.name);
    this.mounted.set(key, volume);
    this.log?.info('fs', `mount ${volume.name}: (${volume.used} of ${volume.capacity} bytes used)`);
  }

  volumes(): VolumeInfo[] {
    return [...this.mounted.values()].map((v) => {
      const used = v.used;
      return { name: v.name, capacity: v.capacity, used, free: v.capacity - used };
    });
  }

  stat(path: string): Stat {
    return toStat(this.find(path).node);
  }

  exists(path: string): boolean {
    try {
      this.find(path);
      return true;
    } catch (e) {
      if (e instanceof FsError && (e.code === 'not-found' || e.code === 'not-dir')) return false;
      throw e;
    }
  }

  /** The path as stored: absolute, with the original upper and lower case. */
  realPath(path: string): string {
    const { volume, parts } = this.locate(path);
    const [, ...below] = volume.lookupChain(parts);
    return formatPath({ volume: volume.name, parts: below.map((n) => n.name) });
  }

  /** Entries of a folder, sorted by name. */
  readDir(path: string): Stat[] {
    const { volume, node } = this.find(path);
    return volume.list(node).map(toStat);
  }

  /** With `parents`, also creates missing folders on the way and accepts an existing folder. */
  makeDir(path: string, options: { parents?: boolean } = {}): void {
    this.traced('info', `makedir ${path}${options.parents ? ' (with parents)' : ''}`, () => this.doMakeDir(path, options));
  }

  private doMakeDir(path: string, options: { parents?: boolean }): void {
    if (!options.parents) {
      const { volume, parent, name } = this.findParent(path);
      volume.createDir(parent, name);
      return;
    }
    const { volume, parts } = this.locate(path);
    let dir = volume.lookup([]);
    parts.forEach((part, i) => {
      const exists = dir.children?.has(part.toLowerCase());
      dir = exists ? volume.lookup(parts.slice(0, i + 1)) : volume.createDir(dir, part);
      if (dir.type !== 'dir') throw new FsError('not-dir', part);
    });
  }

  readFile(path: string): string {
    return this.traced('debug', `read ${path}`, () => {
      const { volume, node } = this.find(path);
      return volume.read(node);
    });
  }

  /** Creates the file or replaces its contents; with `append`, adds to the end. */
  writeFile(path: string, content: string, options: { append?: boolean } = {}): void {
    const what = `${options.append ? 'append' : 'write'} ${path} (${content.length} chars)`;
    this.traced('info', what, () => {
      const { volume, parent, name } = this.findParent(path);
      volume.writeFile(parent, name, content, options.append);
    });
  }

  /** The contents as bytes: exactly those written for a binary file, UTF-8 for a text file. */
  readBytes(path: string): Uint8Array {
    return this.traced('debug', `read ${path}`, () => {
      const { volume, node } = this.find(path);
      return volume.readBytes(node);
    });
  }

  /**
   * Like writeFile, with bytes. Bytes that spell text make an ordinary text file; anything
   * else makes a binary file, which readFile can only show roughly.
   */
  writeBytes(path: string, bytes: Uint8Array, options: { append?: boolean } = {}): void {
    const what = `${options.append ? 'append' : 'write'} ${path} (${bytes.length} bytes)`;
    this.traced('info', what, () => {
      const { volume, parent, name } = this.findParent(path);
      volume.writeBytes(parent, name, bytes, options.append);
    });
  }

  /** Deletes a file or folder. A folder with contents needs `recursive`. */
  remove(path: string, options: { recursive?: boolean } = {}): void {
    this.traced('info', `delete ${path}${options.recursive ? ' (with contents)' : ''}`, () => {
      const { volume, node } = this.find(path);
      volume.remove(node, options.recursive);
    });
  }

  /** Renames or moves within one volume. The target must not exist. */
  rename(from: string, to: string): void {
    this.traced('info', `rename ${from} to ${to}`, () => {
      const source = this.find(from);
      const target = this.findParent(to);
      if (source.volume !== target.volume) throw new FsError('cross-device', to);
      source.volume.move(source.node, target.parent, target.name);
    });
  }

  /**
   * Copies a file to `to`, or into `to` when that is a folder.
   * A folder needs `recursive`; its contents go into `to`, which is created if missing.
   */
  copy(from: string, to: string, options: { recursive?: boolean } = {}): void {
    // The reads, writes and makedirs it consists of report themselves, after this line.
    this.log?.info('fs', `copy ${from} to ${to}`);
    const source = this.stat(from);
    const target = this.exists(to) ? this.stat(to) : undefined;

    if (source.type === 'file') {
      const destination = target?.type === 'dir' ? join(to, source.name) : to;
      if (source.binary) this.writeBytes(destination, this.readBytes(from));
      else this.writeFile(destination, this.readFile(from));
      return;
    }

    if (!options.recursive) throw new FsError('not-file', from);
    if (target && target.type !== 'dir') throw new FsError('not-dir', to);
    if (isInside(to, from)) throw new FsError('invalid-path', to);
    if (!target) this.makeDir(to);
    for (const entry of this.readDir(from)) {
      this.copy(join(from, entry.name), join(to, entry.name), options);
    }
  }

  setProtection(path: string, protection: string): void {
    this.traced('info', `protect ${path} ${protection}`, () => {
      const { volume, node } = this.find(path);
      volume.setProtection(node, protection);
    });
  }

  /** Runs one operation and reports it: at `level` when done, as a warning when it fails. */
  private traced<T>(level: 'debug' | 'info', what: string, run: () => T): T {
    if (!this.log) return run();
    let result: T;
    try {
      result = run();
    } catch (e) {
      this.log.warn('fs', `${what} failed: ${e instanceof FsError ? e.message : e}`);
      throw e;
    }
    this.log.add(level, 'fs', what);
    return result;
  }

  private locate(path: string): { volume: Volume; parts: string[] } {
    const parsed = parsePath(path);
    const volume = this.mounted.get(parsed.volume.toLowerCase());
    if (!volume) throw new FsError('no-volume', parsed.volume);
    return { volume, parts: parsed.parts };
  }

  private find(path: string): { volume: Volume; node: Inode } {
    const { volume, parts } = this.locate(path);
    return { volume, node: volume.lookup(parts) };
  }

  /** The folder that holds (or will hold) the last name of `path`. */
  private findParent(path: string): { volume: Volume; parent: Inode; name: string } {
    const { volume, parts } = this.locate(path);
    const name = parts[parts.length - 1];
    if (name === undefined) throw new FsError('invalid-path', path);
    const parent = volume.lookup(parts.slice(0, -1));
    if (parent.type !== 'dir') throw new FsError('not-dir', parent.name);
    return { volume, parent, name };
  }
}

function toStat(node: Inode): Stat {
  const { name, type, size, modified, protection } = node;
  return { name, type, size, modified, protection, ...(node.binary && { binary: true as const }) };
}

function join(dir: string, name: string): string {
  const { volume, parts } = parsePath(dir);
  return formatPath({ volume, parts: [...parts, name] });
}
