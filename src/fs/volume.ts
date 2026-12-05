import { StorageFullError, type StorageBackend } from '../storage/backend';
import { concatBytes, encodeText, fromBase64, lossyText, textOf, toBase64 } from './bytes';
import { FsError } from './errors';

/**
 * One disk. Every file and folder is an inode stored under its own key:
 *
 *   bos:fs:<volume>:meta     schema version, next id, bytes used
 *   bos:fs:<volume>:i:<id>   inode (name, type, size, ..., children for folders)
 *   bos:fs:<volume>:d:<id>   file contents: the text, or base64 for a binary file
 *
 * Nothing is cached here: every call reads the backend. The persistent backend is itself a
 * copy in memory of the machine's store (see storage/cached.ts).
 */

export type NodeType = 'file' | 'dir';

export interface Inode {
  id: number;
  type: NodeType;
  name: string;
  parent: number | null;
  /** Bytes of content (text counts as UTF-8). Folders are 0. */
  size: number;
  /** Files only: the contents are not text, and are stored as base64. */
  binary?: true;
  /** Milliseconds since the epoch. */
  modified: number;
  /** AmigaDOS bits in the order "hsparwed"; a dash means the bit is off. */
  protection: string;
  /** Folders only: lower-cased name -> inode id. */
  children?: Map<string, number>;
}

interface Meta {
  version: 1;
  nextId: number;
  used: number;
}

export interface VolumeOptions {
  /** Bytes of file content the volume holds before it reports "Disk full". */
  capacity: number;
  now?: () => number;
}

export const DEFAULT_PROTECTION = '----rwed';
const PROTECTION_PATTERN = /^[h-][s-][p-][a-][r-][w-][e-][d-]$/;
const ROOT_ID = 1;
const MAX_NAME_LENGTH = 107;

const byteLength = (s: string) => encodeText(s).length;

export class Volume {
  readonly capacity: number;
  private readonly prefix: string;
  private readonly now: () => number;

  constructor(
    readonly name: string,
    private readonly backend: StorageBackend,
    options: VolumeOptions,
  ) {
    validateName(name);
    this.capacity = options.capacity;
    this.now = options.now ?? Date.now;
    this.prefix = `bos:fs:${name.toLowerCase()}:`;
    if (this.backend.get(this.prefix + 'meta') === null) this.format();
    else this.getMeta(); // refuses a disk written by another schema version
  }

  /** Erases the disk and writes an empty root folder. */
  format(): void {
    for (const key of this.backend.keys(this.prefix)) this.backend.remove(key);
    this.putInode({
      id: ROOT_ID,
      type: 'dir',
      name: this.name,
      parent: null,
      size: 0,
      modified: this.now(),
      protection: DEFAULT_PROTECTION,
      children: new Map(),
    });
    this.putMeta({ version: 1, nextId: ROOT_ID + 1, used: 0 });
  }

  get used(): number {
    return this.getMeta().used;
  }

  /** The inodes from the root down to the object at `parts`. */
  lookupChain(parts: string[]): Inode[] {
    let node = this.getInode(ROOT_ID);
    const chain = [node];
    for (const part of parts) {
      if (!node.children) throw new FsError('not-dir', node.name);
      const id = node.children.get(part.toLowerCase());
      if (id === undefined) throw new FsError('not-found', part);
      node = this.getInode(id);
      chain.push(node);
    }
    return chain;
  }

  lookup(parts: string[]): Inode {
    const chain = this.lookupChain(parts);
    return chain[chain.length - 1]!;
  }

  list(dir: Inode): Inode[] {
    return [...childrenOf(dir).values()]
      .map((id) => this.getInode(id))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }

  createDir(parent: Inode, name: string): Inode {
    validateName(name);
    const siblings = childrenOf(parent);
    if (siblings.has(name.toLowerCase())) throw new FsError('exists', name);
    const meta = this.getMeta();
    const dir: Inode = {
      id: meta.nextId++,
      type: 'dir',
      name,
      parent: parent.id,
      size: 0,
      modified: this.now(),
      protection: DEFAULT_PROTECTION,
      children: new Map(),
    };
    this.putInode(dir);
    siblings.set(name.toLowerCase(), dir.id);
    parent.modified = dir.modified;
    this.putInode(parent);
    this.putMeta(meta);
    return dir;
  }

  /** The contents as text. A binary file is shown as well as its bytes allow; see readBytes. */
  read(file: Inode): string {
    const data = this.data(file);
    return file.binary ? lossyText(fromBase64(data)) : data;
  }

  /** The contents as bytes: exactly those written for a binary file, UTF-8 for text. */
  readBytes(file: Inode): Uint8Array {
    const data = this.data(file);
    return file.binary ? fromBase64(data) : encodeText(data);
  }

  private data(file: Inode): string {
    if (file.type !== 'file') throw new FsError('not-file', file.name);
    if (file.protection[4] !== 'r') throw new FsError('protected', file.name);
    return this.backend.get(this.dataKey(file.id)) ?? '';
  }

  /** Creates the file, or replaces (or extends) its contents, with text. */
  writeFile(parent: Inode, name: string, content: string, append = false): Inode {
    const existing = this.writable(parent, name);
    // Text added to a binary file is added to its bytes, or the file would be ruined.
    if (append && existing?.binary) return this.writeBytes(parent, name, encodeText(content), true);
    const data = append && existing ? this.read(existing) + content : content;
    return this.store(parent, name, existing, data, byteLength(data), false);
  }

  /**
   * Creates the file, or replaces (or extends) its contents, with bytes. Bytes that spell
   * text make an ordinary text file; anything else makes a binary one.
   */
  writeBytes(parent: Inode, name: string, bytes: Uint8Array, append = false): Inode {
    const existing = this.writable(parent, name);
    const all = append && existing ? concatBytes(this.readBytes(existing), bytes) : bytes;
    const text = textOf(all);
    return this.store(parent, name, existing, text ?? toBase64(all), all.length, text === null);
  }

  /** The file called `name` in `parent` if there is one, after checking it may be written. */
  private writable(parent: Inode, name: string): Inode | undefined {
    validateName(name);
    const existingId = childrenOf(parent).get(name.toLowerCase());
    const existing = existingId === undefined ? undefined : this.getInode(existingId);
    if (existing) {
      if (existing.type !== 'file') throw new FsError('not-file', name);
      if (existing.protection[5] !== 'w') throw new FsError('protected', name);
    }
    return existing;
  }

  private store(parent: Inode, name: string, existing: Inode | undefined, data: string, size: number, binary: boolean): Inode {
    const siblings = childrenOf(parent);
    const meta = this.getMeta();
    meta.used += size - (existing?.size ?? 0);
    if (meta.used > this.capacity) throw new FsError('disk-full', this.name);

    const file: Inode = existing ?? {
      id: meta.nextId++,
      type: 'file',
      name,
      parent: parent.id,
      size: 0,
      modified: 0,
      protection: DEFAULT_PROTECTION,
    };
    file.size = size;
    file.modified = this.now();
    if (binary) file.binary = true;
    else delete file.binary;

    // Data first: if the store is full, the old file is still intact.
    this.put(this.dataKey(file.id), data);
    this.putInode(file);
    if (!existing) {
      siblings.set(name.toLowerCase(), file.id);
      parent.modified = file.modified;
      this.putInode(parent);
    }
    this.putMeta(meta);
    return file;
  }

  remove(node: Inode, recursive = false): void {
    if (node.parent === null) throw new FsError('protected', node.name);
    if (node.children?.size && !recursive) throw new FsError('dir-not-empty', node.name);

    const doomed = this.subtree(node);
    for (const n of doomed) {
      if (n.protection[7] !== 'd') throw new FsError('protected', n.name);
    }

    const parent = this.getInode(node.parent);
    childrenOf(parent).delete(node.name.toLowerCase());
    parent.modified = this.now();
    this.putInode(parent);

    const meta = this.getMeta();
    for (const n of doomed) {
      this.backend.remove(this.inodeKey(n.id));
      this.backend.remove(this.dataKey(n.id));
      meta.used -= n.size;
    }
    this.putMeta(meta);
  }

  /** Renames and/or moves within this volume. */
  move(node: Inode, newParent: Inode, newName: string): void {
    validateName(newName);
    if (node.parent === null) throw new FsError('protected', node.name);
    const targets = childrenOf(newParent);
    const occupant = targets.get(newName.toLowerCase());
    if (occupant !== undefined && occupant !== node.id) throw new FsError('exists', newName);

    for (let p: Inode | null = newParent; p; p = p.parent === null ? null : this.getInode(p.parent)) {
      if (p.id === node.id) throw new FsError('invalid-path', newName);
    }

    const oldParent = node.parent === newParent.id ? newParent : this.getInode(node.parent);
    childrenOf(oldParent).delete(node.name.toLowerCase());
    targets.set(newName.toLowerCase(), node.id);
    node.name = newName;
    node.parent = newParent.id;
    oldParent.modified = newParent.modified = this.now();

    this.putInode(node);
    this.putInode(newParent);
    if (oldParent !== newParent) this.putInode(oldParent);
  }

  setProtection(node: Inode, protection: string): void {
    if (!PROTECTION_PATTERN.test(protection)) throw new FsError('invalid-name', protection);
    node.protection = protection;
    this.putInode(node);
  }

  private subtree(node: Inode): Inode[] {
    const out = [node];
    for (const id of node.children?.values() ?? []) out.push(...this.subtree(this.getInode(id)));
    return out;
  }

  private inodeKey(id: number): string {
    return `${this.prefix}i:${id}`;
  }

  private dataKey(id: number): string {
    return `${this.prefix}d:${id}`;
  }

  private getMeta(): Meta {
    const raw = this.backend.get(this.prefix + 'meta');
    const meta = raw === null ? null : (JSON.parse(raw) as Meta);
    if (meta?.version !== 1) throw new FsError('bad-volume', this.name);
    return meta;
  }

  private putMeta(meta: Meta): void {
    this.put(this.prefix + 'meta', JSON.stringify(meta));
  }

  private getInode(id: number): Inode {
    const raw = this.backend.get(this.inodeKey(id));
    if (raw === null) throw new FsError('bad-volume', this.name);
    const stored = JSON.parse(raw) as Omit<Inode, 'children'> & { children?: Record<string, number> };
    // A Map, so that names like "constructor" or "__proto__" are ordinary names.
    return { ...stored, children: stored.children && new Map(Object.entries(stored.children)) };
  }

  private putInode(node: Inode): void {
    this.put(
      this.inodeKey(node.id),
      JSON.stringify({ ...node, children: node.children && Object.fromEntries(node.children) }),
    );
  }

  private put(key: string, value: string): void {
    try {
      this.backend.set(key, value);
    } catch (e) {
      if (e instanceof StorageFullError) throw new FsError('disk-full', this.name);
      throw e;
    }
  }
}

function childrenOf(node: Inode): Map<string, number> {
  if (!node.children) throw new FsError('not-dir', node.name);
  return node.children;
}

function validateName(name: string): void {
  if (name === '' || name.length > MAX_NAME_LENGTH || /[/:]/.test(name)) {
    throw new FsError('invalid-name', name);
  }
}
