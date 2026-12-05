import { toBase64 } from '../fs';
import { buildWorkerCode, type ProgramConfig } from './worker-source';

/**
 * How a WebAssembly program runs: as the body of a JavaScript program. This text is that
 * program. It is handed the same system calls as any other (see worker-source.ts) and
 * nothing more, instantiates the module, and gives it WASI (wasi_snapshot_preview1) built on
 * those calls. So a .wasm program sits behind the same wall and in front of the same system
 * call table as a .js one; there is no second way out of the sandbox.
 *
 * A module calls its imports and waits for the answer, but our system calls are
 * asynchronous. JavaScript Promise Integration bridges the two: an import wrapped in
 * WebAssembly.Suspending may return a promise, and the module sleeps until it settles.
 *
 * What a program sees:
 *   - fd 0 is the Shell's command line, fd 1 and 2 print into its window, line by line.
 *   - fd 3 is the current directory, the one preopened directory, named ".". Paths are
 *     AmigaDOS paths ("Work:Notes", "/" for the parent); "." and ".." work as well.
 *   - An open file is held whole in memory and written back when it is closed or the
 *     program ends.
 *   - Beyond WASI there is the import module "bos": sound, windows, the language model and
 *     the process table (to read).
 *
 * Like the bootstrap it is kept as text, and must not contain a backtick.
 */
const RUNNER = String.raw`
if (typeof WebAssembly.Suspending !== 'function' || typeof WebAssembly.promising !== 'function') {
  throw __name + ': This browser cannot run WebAssembly programs yet (it lacks JavaScript Promise Integration)';
}

const E = { SUCCESS: 0, ACCES: 2, BADF: 8, BUSY: 10, EXIST: 20, INVAL: 28, IO: 29, ISDIR: 31, NOENT: 44,
  NOBUFS: 42, NOSPC: 51, NOSYS: 52, NOTDIR: 54, NOTEMPTY: 55, NOTSUP: 58, SPIPE: 70, XDEV: 75 };
const CODES = { 'not-found': E.NOENT, 'exists': E.EXIST, 'not-dir': E.NOTDIR, 'not-file': E.ISDIR,
  'dir-not-empty': E.NOTEMPTY, 'disk-full': E.NOSPC, 'no-volume': E.NOENT, 'invalid-name': E.INVAL,
  'invalid-path': E.INVAL, 'protected': E.ACCES, 'in-use': E.BUSY, 'cross-device': E.XDEV, 'bad-call': E.INVAL, 'bad-sound': E.INVAL,
  'no-model': E.NOENT, 'busy': E.BUSY, 'bad-request': E.INVAL };
const FILETYPE = { char: 2, dir: 3, file: 4 };
const DIRENT_SIZE = 24;

// Thrown through the module's frames to end a program that called proc_exit.
class Exit { constructor(code) { this.code = code; } }
// Thrown by the code below to refuse a call with a WASI error number.
class Refused { constructor(errno) { this.errno = errno; } }

// A failed system call carries a code; anything else is a mistake in this runner.
const errnoOf = (e) => {
  if (e instanceof Refused) return e.errno;
  if (!e || typeof e.code !== 'string') throw e;
  return Object.hasOwn(CODES, e.code) ? CODES[e.code] : E.IO;
};
const sync = (fn) => (...a) => {
  try { return fn(...a) || E.SUCCESS; } catch (e) { if (e instanceof Exit) throw e; return errnoOf(e); }
};
const waiting = (fn) => new WebAssembly.Suspending(async (...a) => {
  try { return (await fn(...a)) || E.SUCCESS; } catch (e) { if (e instanceof Exit) throw e; return errnoOf(e); }
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let memory;
const view = () => new DataView(memory.buffer);
const mem = () => new Uint8Array(memory.buffer);
const string = (ptr, length) => decoder.decode(mem().slice(ptr, ptr + length));

// Paths: "." and ".." in AmigaDOS terms, then made absolute from the directory of the fd.
const amiga = (path) => {
  const parts = path.split('/');
  const out = [];
  for (const part of parts) {
    if (part !== '.') out.push(part === '..' ? '' : part);
  }
  // An empty part means "parent", but a single slash at the end is ignored: add one.
  return out.join('/') + (parts[parts.length - 1] === '..' ? '/' : '');
};
const resolve = (fd, ptr, length) => {
  const dir = fds.get(fd);
  if (!dir) throw new Refused(E.BADF);
  if (dir.kind !== 'dir') throw new Refused(E.NOTDIR);
  const path = amiga(string(ptr, length));
  const colon = path.indexOf(':');
  if (colon > 0) return path;
  if (colon === 0) return dir.path.slice(0, dir.path.indexOf(':')) + path;
  return dir.path.endsWith(':') ? dir.path + path : dir.path + '/' + path;
};
const statOrNull = async (path) => {
  try { return await fs.stat(path); } catch (e) { if (e && e.code === 'not-found') return null; throw e; }
};

// The window: output is shown a line at a time; an unfinished line becomes the prompt of
// the next question, as with "Name? " followed by a read.
const tty = { text: '', out: new TextDecoder(), err: new TextDecoder() };
const show = (text) => {
  const lines = (tty.text + text).split('\n');
  tty.text = lines.pop();
  for (const line of lines) print(line);
};
const flushTty = () => {
  if (tty.text) print(tty.text);
  tty.text = '';
};
let typed = new Uint8Array(0);
const readLine = async (length) => {
  if (typed.length === 0) {
    const prompt = tty.text;
    tty.text = '';
    typed = encoder.encode((await input(prompt)) + '\n');
  }
  const chunk = typed.subarray(0, length);
  typed = typed.subarray(chunk.length);
  return chunk;
};

const fds = new Map([
  [0, { kind: 'in' }],
  [1, { kind: 'out', decoder: tty.out }],
  [2, { kind: 'out', decoder: tty.err }],
  [3, { kind: 'dir', path: cwd, preopen: '.' }],
]);
let nextFd = 4;
const handle = (fd) => {
  const h = fds.get(fd);
  if (!h) throw new Refused(E.BADF);
  return h;
};
const typeOf = (h) => (h.kind === 'file' ? 'file' : h.kind === 'dir' ? 'dir' : 'char');

const fileWrite = (file, bytes) => {
  if (!file.write) throw new Refused(E.BADF);
  if (file.append) file.pos = file.size;
  const end = file.pos + bytes.length;
  if (end > file.data.length) {
    const grown = new Uint8Array(Math.max(end, file.data.length * 2, 1024));
    grown.set(file.data.subarray(0, file.size));
    file.data = grown;
  }
  file.data.set(bytes, file.pos);
  file.pos = end;
  file.size = Math.max(file.size, end);
  file.dirty = true;
};
const save = async (file) => {
  if (!file.dirty) return;
  file.dirty = false;
  await fs.writeBytes(file.path, file.data.slice(0, file.size));
};

const iovecs = (ptr, count) => {
  const dv = view();
  const list = [];
  for (let i = 0; i < count; i++) list.push([dv.getUint32(ptr + i * 8, true), dv.getUint32(ptr + i * 8 + 4, true)]);
  return list;
};
const putFilestat = (ptr, type, size, modified) => {
  mem().fill(0, ptr, ptr + 64);
  const dv = view();
  const time = BigInt(Math.round(modified)) * 1000000n;
  dv.setUint8(ptr + 16, FILETYPE[type]);
  dv.setBigUint64(ptr + 24, 1n, true);
  dv.setBigUint64(ptr + 32, BigInt(size), true);
  dv.setBigUint64(ptr + 40, time, true);
  dv.setBigUint64(ptr + 48, time, true);
  dv.setBigUint64(ptr + 56, time, true);
};
const strings = (list) => list.map((s) => encoder.encode(s + '\0'));
const argv = strings([__name, ...args]);
const sizes = (list, countPtr, sizePtr) => {
  view().setUint32(countPtr, list.length, true);
  view().setUint32(sizePtr, list.reduce((sum, s) => sum + s.length, 0), true);
};
const table = (list, tablePtr, bufferPtr) => {
  for (const s of list) {
    view().setUint32(tablePtr, bufferPtr, true);
    mem().set(s, bufferPtr);
    tablePtr += 4;
    bufferPtr += s.length;
  }
};

const wasi = {
  args_sizes_get: sync((countPtr, sizePtr) => sizes(argv, countPtr, sizePtr)),
  args_get: sync((tablePtr, bufferPtr) => table(argv, tablePtr, bufferPtr)),
  environ_sizes_get: sync((countPtr, sizePtr) => sizes([], countPtr, sizePtr)),
  environ_get: sync(() => {}),

  clock_time_get: sync((id, precision, ptr) => {
    const ms = id === 0 ? Date.now() : performance.now();
    view().setBigUint64(ptr, BigInt(Math.round(ms * 1e6)), true);
  }),
  random_get: sync((ptr, length) => {
    for (let done = 0; done < length; done += 65536) {
      const chunk = new Uint8Array(Math.min(65536, length - done));
      crypto.getRandomValues(chunk);
      mem().set(chunk, ptr + done);
    }
  }),
  sched_yield: sync(() => {}),
  proc_exit: (code) => { throw new Exit(code); },

  fd_write: sync((fd, iovsPtr, iovsCount, writtenPtr) => {
    const h = handle(fd);
    if (h.kind !== 'out' && h.kind !== 'file') throw new Refused(h.kind === 'dir' ? E.ISDIR : E.BADF);
    let written = 0;
    for (const [ptr, length] of iovecs(iovsPtr, iovsCount)) {
      const bytes = mem().slice(ptr, ptr + length);
      if (h.kind === 'out') show(h.decoder.decode(bytes, { stream: true }));
      else fileWrite(h, bytes);
      written += length;
    }
    view().setUint32(writtenPtr, written, true);
  }),

  fd_read: waiting(async (fd, iovsPtr, iovsCount, readPtr) => {
    const h = handle(fd);
    if (h.kind !== 'in' && h.kind !== 'file') throw new Refused(h.kind === 'dir' ? E.ISDIR : E.BADF);
    const targets = iovecs(iovsPtr, iovsCount);
    const wanted = targets.reduce((sum, t) => sum + t[1], 0);
    let data;
    if (h.kind === 'in') {
      data = wanted > 0 ? await readLine(wanted) : new Uint8Array(0);
    } else {
      data = h.data.subarray(h.pos, Math.max(h.pos, Math.min(h.size, h.pos + wanted)));
      h.pos += data.length;
    }
    let offset = 0;
    for (const [ptr, length] of targets) {
      const chunk = data.subarray(offset, offset + length);
      mem().set(chunk, ptr);
      offset += chunk.length;
    }
    view().setUint32(readPtr, data.length, true);
  }),

  fd_seek: sync((fd, offset, whence, resultPtr) => {
    const h = handle(fd);
    if (h.kind !== 'file') throw new Refused(h.kind === 'dir' ? E.ISDIR : E.SPIPE);
    const target = (whence === 0 ? 0 : whence === 1 ? h.pos : h.size) + Number(offset);
    if (whence > 2 || target < 0) throw new Refused(E.INVAL);
    h.pos = target;
    view().setBigUint64(resultPtr, BigInt(target), true);
  }),
  fd_tell: sync((fd, resultPtr) => {
    const h = handle(fd);
    if (h.kind !== 'file') throw new Refused(E.SPIPE);
    view().setBigUint64(resultPtr, BigInt(h.pos), true);
  }),

  fd_close: waiting(async (fd) => {
    const h = handle(fd);
    fds.delete(fd);
    if (h.kind === 'file') await save(h);
  }),
  fd_sync: waiting(async (fd) => {
    const h = handle(fd);
    if (h.kind === 'file') await save(h);
  }),
  fd_datasync: waiting(async (fd) => {
    const h = handle(fd);
    if (h.kind === 'file') await save(h);
  }),

  fd_fdstat_get: sync((fd, ptr) => {
    const h = handle(fd);
    mem().fill(0, ptr, ptr + 24);
    const dv = view();
    dv.setUint8(ptr, FILETYPE[typeOf(h)]);
    dv.setBigUint64(ptr + 8, 0xffffffffffffffffn, true);
    dv.setBigUint64(ptr + 16, 0xffffffffffffffffn, true);
  }),
  fd_filestat_get: waiting(async (fd, ptr) => {
    const h = handle(fd);
    if (h.kind === 'file') putFilestat(ptr, 'file', h.size, Date.now());
    else if (h.kind === 'dir') putFilestat(ptr, 'dir', 0, (await fs.stat(h.path)).modified);
    else putFilestat(ptr, 'char', 0, 0);
  }),

  fd_prestat_get: sync((fd, ptr) => {
    const h = fds.get(fd);
    if (!h || h.preopen === undefined) throw new Refused(E.BADF);
    view().setUint32(ptr, 0, true);
    view().setUint32(ptr + 4, encoder.encode(h.preopen).length, true);
  }),
  fd_prestat_dir_name: sync((fd, ptr, length) => {
    const h = fds.get(fd);
    if (!h || h.preopen === undefined) throw new Refused(E.BADF);
    mem().set(encoder.encode(h.preopen).subarray(0, length), ptr);
  }),

  fd_readdir: waiting(async (fd, ptr, length, cookie, usedPtr) => {
    const h = handle(fd);
    if (h.kind !== 'dir') throw new Refused(E.NOTDIR);
    if (!h.entries || cookie === 0n) h.entries = await fs.readDir(h.path);
    // Entries are packed until the buffer is full; the last may be cut short, which tells
    // the caller to ask again from its cookie.
    let used = 0;
    for (let index = Number(cookie); index < h.entries.length && used < length; index++) {
      const name = encoder.encode(h.entries[index].name);
      const record = new Uint8Array(DIRENT_SIZE + name.length);
      const dv = new DataView(record.buffer);
      dv.setBigUint64(0, BigInt(index + 1), true);
      dv.setBigUint64(8, BigInt(index + 1), true);
      dv.setUint32(16, name.length, true);
      dv.setUint8(20, FILETYPE[h.entries[index].type]);
      record.set(name, DIRENT_SIZE);
      const fits = record.subarray(0, length - used);
      mem().set(fits, ptr + used);
      used += fits.length;
    }
    view().setUint32(usedPtr, used, true);
  }),

  path_open: waiting(async (dirFd, dirFlags, pathPtr, pathLength, oflags, rights, inheriting, fdFlags, resultPtr) => {
    const path = resolve(dirFd, pathPtr, pathLength);
    const create = (oflags & 1) !== 0, directory = (oflags & 2) !== 0, excl = (oflags & 4) !== 0, trunc = (oflags & 8) !== 0;
    const write = (rights & 64n) !== 0n;
    const stat = await statOrNull(path);
    let opened;
    if (directory || (stat && stat.type === 'dir')) {
      if (!stat) throw new Refused(E.NOENT);
      if (stat.type !== 'dir') throw new Refused(E.NOTDIR);
      if (write && !directory) throw new Refused(E.ISDIR);
      opened = { kind: 'dir', path };
    } else {
      if (!stat && !create) throw new Refused(E.NOENT);
      if (stat && create && excl) throw new Refused(E.EXIST);
      // A new file exists from now on, as a program expects, also if nothing is written.
      if (!stat) await fs.writeBytes(path, new Uint8Array(0));
      const data = stat && !trunc ? await fs.readBytes(path) : new Uint8Array(0);
      opened = { kind: 'file', path, data, size: data.length, pos: 0, write, append: (fdFlags & 1) !== 0, dirty: Boolean(stat && trunc) };
    }
    const fd = nextFd++;
    fds.set(fd, opened);
    view().setUint32(resultPtr, fd, true);
  }),

  path_filestat_get: waiting(async (dirFd, flags, pathPtr, pathLength, ptr) => {
    const stat = await fs.stat(resolve(dirFd, pathPtr, pathLength));
    putFilestat(ptr, stat.type, stat.size, stat.modified);
  }),
  path_create_directory: waiting(async (dirFd, pathPtr, pathLength) => {
    await fs.makeDir(resolve(dirFd, pathPtr, pathLength));
  }),
  path_remove_directory: waiting(async (dirFd, pathPtr, pathLength) => {
    const path = resolve(dirFd, pathPtr, pathLength);
    if ((await fs.stat(path)).type !== 'dir') throw new Refused(E.NOTDIR);
    await fs.remove(path);
  }),
  path_unlink_file: waiting(async (dirFd, pathPtr, pathLength) => {
    const path = resolve(dirFd, pathPtr, pathLength);
    if ((await fs.stat(path)).type === 'dir') throw new Refused(E.ISDIR);
    await fs.remove(path);
  }),
  path_rename: waiting(async (fromFd, fromPtr, fromLength, toFd, toPtr, toLength) => {
    const from = resolve(fromFd, fromPtr, fromLength);
    const to = resolve(toFd, toPtr, toLength);
    // A rename replaces a file that is in the way, as programs expect.
    const target = await statOrNull(to);
    if (target && target.type === 'file' && (await fs.stat(from)).type === 'file') await fs.remove(to);
    await fs.rename(from, to);
  }),

  // Only clocks can be waited for: this is how a program sleeps.
  poll_oneoff: waiting(async (inPtr, outPtr, count, firedPtr) => {
    const dv = view();
    const clocks = [];
    for (let i = 0; i < count; i++) {
      const sub = inPtr + i * 48;
      if (dv.getUint8(sub + 8) !== 0) throw new Refused(E.NOTSUP);
      let ms = Number(dv.getBigUint64(sub + 24, true)) / 1e6;
      if (dv.getUint16(sub + 40, true) & 1) ms = Math.max(0, ms - (dv.getUint32(sub + 16, true) === 0 ? Date.now() : performance.now()));
      clocks.push({ userdata: dv.getBigUint64(sub, true), ms });
    }
    if (clocks.length === 0) throw new Refused(E.INVAL);
    const shortest = Math.min(...clocks.map((c) => c.ms));
    await sleep(shortest);
    let fired = 0;
    for (const clock of clocks) {
      if (clock.ms > shortest) continue;
      const event = outPtr + fired * 32;
      mem().fill(0, event, event + 32);
      view().setBigUint64(event, clock.userdata, true);
      fired++;
    }
    view().setUint32(firedPtr, fired, true);
  }),
};
for (const name of ['clock_res_get', 'fd_advise', 'fd_allocate', 'fd_fdstat_set_flags', 'fd_fdstat_set_rights',
  'fd_filestat_set_size', 'fd_filestat_set_times', 'fd_pread', 'fd_pwrite', 'fd_renumber', 'path_filestat_set_times',
  'path_link', 'path_readlink', 'path_symlink', 'proc_raise', 'sock_accept', 'sock_recv', 'sock_send', 'sock_shutdown']) {
  wasi[name] = () => E.NOSYS;
}

// The windows of the program by number, each with its wait for the next event, if one is
// under way.
const wins = new Map();
let nextWin = 1;
const win = (id) => {
  const w = wins.get(id);
  if (!w) throw new Refused(E.BADF);
  return w;
};
const json = (ptr, length) => {
  try { return JSON.parse(string(ptr, length)); } catch (e) { throw new Refused(E.INVAL); }
};
// An event as text. The first line says what happened, its words separated by one blank:
//   click <id>     enter <id>     close
//   key <id> <0, or 1 with Shift> <which key: KeyA> <what it types: a>
//   pick <id> <row> <cell>
// Then one line "<id>=<value>" for every field and checkbox of the window.
const eventText = (event) => {
  const head = event.type === 'key' ? ['key', event.id, event.shift ? 1 : 0, event.code, event.key]
    : event.type === 'pick' ? ['pick', event.id, event.row, event.cell]
    : event.type === 'close' ? ['close'] : [event.type, event.id];
  const lines = [head.join(' ')];
  for (const [id, value] of Object.entries(event.values || {})) lines.push(id + '=' + String(value).replace(/\n/g, ' '));
  return lines.join('\n');
};

// The JSON of a value read from the pipe that did not fit the buffer, kept for the next call.
let heldValue = null;

// What Browser OS offers beyond WASI, as the import module "bos". Each goes through a
// system call like everything else. A tune is handed over as text.
const bos = {
  sound_play: waiting(async (ptr, length, channel, wait) => {
    const tune = string(ptr, length);
    await (wait ? sound.play(tune, channel) : sound.start(tune, channel));
  }),
  // The same without waiting, to begin at a time of day in milliseconds (0: at once).
  sound_play_at: waiting(async (ptr, length, channel, at) => {
    await sound.start(string(ptr, length), channel, { at: Number(at) });
  }),
  sound_stop: waiting(async (channel) => {
    await sound.stop(channel < 0 ? undefined : channel);
  }),
  sound_sample: waiting(async (slot, ptr, length, rate, loop) => {
    await sound.sample(slot, length === 0 ? null : mem().slice(ptr, ptr + length), { rate, loop: loop !== 0 });
  }),

  // Windows. What a window shows crosses as JSON text, the same description a JavaScript
  // program hands to openWindow, and is checked by the system like that one.
  win_open: waiting(async (ptr, length, resultPtr) => {
    const handle = await openWindow(json(ptr, length));
    wins.set(nextWin, { handle, pending: null });
    view().setUint32(resultPtr, nextWin++, true);
  }),
  win_show: waiting(async (id, ptr, length) => {
    await win(id).handle.show(json(ptr, length));
  }),
  win_title: waiting(async (id, ptr, length) => {
    await win(id).handle.setTitle(string(ptr, length));
  }),
  // Waits for what happens in the window, at most timeout milliseconds (below 0: for as
  // long as it takes), and writes it as text; nothing written means nothing happened. A
  // wait that ran out is kept, for a window allows one wait at a time.
  win_event: waiting(async (id, ptr, capacity, usedPtr, timeout) => {
    const w = win(id);
    if (!w.pending) w.pending = w.handle.event();
    const event = timeout < 0 ? await w.pending : await Promise.race([w.pending, sleep(timeout).then(() => null)]);
    let bytes = new Uint8Array(0);
    if (event) {
      w.pending = null;
      bytes = encoder.encode(eventText(event)).subarray(0, capacity);
    }
    mem().set(bytes, ptr);
    view().setUint32(usedPtr, bytes.length, true);
  }),
  win_close: waiting(async (id) => {
    const w = win(id);
    wins.delete(id);
    await w.handle.close();
  }),

  // The language model: a question as text, the answer written to the buffer (cut off at
  // its size) and its length in bytes to usedPtr. maxTokens 0 means the default.
  ai_ask: waiting(async (ptr, length, answerPtr, capacity, usedPtr, maxTokens) => {
    const answer = await ai.ask(string(ptr, length), maxTokens > 0 ? { maxTokens } : undefined);
    const bytes = encoder.encode(answer).subarray(0, capacity);
    mem().set(bytes, answerPtr);
    view().setUint32(usedPtr, bytes.length, true);
  }),

  // A pipeline. pipe_read writes the next value handed in as JSON text to the buffer and its
  // length in bytes to usedPtr, 0 at the end; a value that does not fit is kept for the next
  // call, which E.NOBUFS says, with the length it needs at usedPtr. pipe_write hands on one
  // value given as JSON text.
  pipe_read: waiting(async (ptr, capacity, usedPtr) => {
    if (heldValue === null) {
      const value = await pipe.read();
      if (value === undefined) {
        view().setUint32(usedPtr, 0, true);
        return;
      }
      heldValue = encoder.encode(JSON.stringify(value));
    }
    view().setUint32(usedPtr, heldValue.length, true);
    if (heldValue.length > capacity) return E.NOBUFS;
    mem().set(heldValue, ptr);
    heldValue = null;
  }),
  pipe_write: waiting(async (ptr, length) => {
    await pipe.write(json(ptr, length));
  }),

  // The process table, to read: one line for each process, oldest first, its words
  // separated by one blank, the command line last because it may hold blanks itself:
  //   <pid> <shell> <state> <seconds running> <1 for the program itself, else 0> <kind> <command>
  // Written to the buffer (cut off at its size), its length in bytes to usedPtr.
  proc_list: waiting(async (ptr, capacity, usedPtr) => {
    const now = Date.now();
    const lines = (await proc.list()).map((p) =>
      [p.pid, p.shell, p.state, Math.max(0, Math.floor((now - p.started) / 1000)), p.self ? 1 : 0, p.kind, p.command].join(' '));
    const bytes = encoder.encode(lines.join('\n')).subarray(0, capacity);
    mem().set(bytes, ptr);
    view().setUint32(usedPtr, bytes.length, true);
  }),
};

const binary = atob(__image);
const image = new Uint8Array(binary.length);
for (let i = 0; i < binary.length; i++) image[i] = binary.charCodeAt(i);

let instance;
try {
  instance = (await WebAssembly.instantiate(image, { wasi_snapshot_preview1: wasi, bos })).instance;
} catch (e) {
  throw __name + ': Not a program this system can run (' + (e && e.message) + ')';
}
memory = instance.exports.memory;
if (!(memory && memory.buffer) || typeof instance.exports._start !== 'function') {
  throw __name + ': Not a program this system can run (it needs a memory and a _start function)';
}

let code = 0;
let trouble;
try {
  await WebAssembly.promising(instance.exports._start)();
} catch (e) {
  if (e instanceof Exit) code = e.code;
  else trouble = e instanceof Error ? e.name + ': ' + e.message : String(e);
}
// What the program left unsaved or unprinted is not lost with it.
for (const h of fds.values()) {
  if (h.kind !== 'file') continue;
  try { await save(h); } catch (e) { show('\n' + h.path + ': Could not be saved (' + (e && e.message) + ')\n'); }
}
flushTty();
if (trouble !== undefined) throw __name + ': ' + trouble;
if (code !== 0) throw __name + ' failed returncode ' + code;
`;

/**
 * The whole text of the worker for one run of a WebAssembly program. `name` is what the
 * program is told it is called (its argv[0]) and what its error messages start with.
 */
export function buildWasmWorkerCode(image: Uint8Array, name: string, config: ProgramConfig): string {
  const head = `const __image = "${toBase64(image)}";\nconst __name = ${JSON.stringify(name)};\n`;
  return buildWorkerCode(head + RUNNER, config);
}
