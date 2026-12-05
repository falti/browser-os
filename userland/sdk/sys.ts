// The Browser OS system library for AssemblyScript programs.
//
// Paths are AmigaDOS paths ("Work:Notes", "Projects/Hello", "/" for the parent), relative to
// the current directory. Functions that can fail return -1, false or null and record the
// reason, which `lastError()` and `errorText()` report.

import * as wasi from "./wasi";

export const STDIN: i32 = 0;
export const STDOUT: i32 = 1;
export const STDERR: i32 = 2;

/** Return code for a failed command, as in AmigaDOS. */
export const RETURN_FAIL: i32 = 20;

/** Open modes for `open`. */
export const MODE_READ: i32 = 0;
/** Create the file, or empty it when it exists. */
export const MODE_WRITE: i32 = 1;
/** Create the file when missing and write at its end. */
export const MODE_APPEND: i32 = 2;

const ERR_ISDIR: i32 = 31;
/** The one preopened directory: the current directory of the Shell that ran the program. */
const FD_CWD: i32 = 3;
const OFLAG_CREAT: i32 = 1;
const OFLAG_DIRECTORY: i32 = 2;
const OFLAG_TRUNC: i32 = 8;
const FDFLAG_APPEND: i32 = 1;
const RIGHT_READ: u64 = 2;
const RIGHT_WRITE: u64 = 64;
const FILETYPE_DIRECTORY: u8 = 3;
const DIRENT_SIZE: i32 = 24;

const iov = memory.data(8);
const slot = memory.data(8);
const statBuffer = memory.data(64);
const pollBuffer = memory.data(80);

let error: i32 = 0;

function check(errno: i32): bool {
  error = errno;
  return errno == 0;
}

/** The WASI error number of the most recent failed call. */
export function lastError(): i32 {
  return error;
}

/** A short description of an error number, in AmigaDOS wording. */
export function errorText(errno: i32): string {
  if (errno == 44) return "object not found";
  if (errno == 20) return "object already exists";
  if (errno == 55) return "directory not empty";
  if (errno == 31 || errno == 54) return "object is not of required type";
  if (errno == 2 || errno == 63) return "object is protected";
  if (errno == 51) return "disk full";
  if (errno == 28) return "invalid name";
  if (errno == 58) return "action not known";
  return "error " + errno.toString();
}

export function exit(code: i32): void {
  wasi.proc_exit(code);
}

/** The command line; element 0 is the program name. */
export function args(): string[] {
  wasi.args_sizes_get(slot, slot + 4);
  const count = load<u32>(slot);
  const size = load<u32>(slot, 4);
  const argv = heap.alloc(count * 4);
  const buffer = heap.alloc(size);
  wasi.args_get(argv, buffer);
  const result = new Array<string>();
  for (let i: u32 = 0; i < count; i++) {
    const ptr = <usize>load<u32>(argv + i * 4);
    result.push(String.UTF8.decodeUnsafe(ptr, buffer + size - ptr, true));
  }
  return result;
}

/** Write `length` bytes from memory. Returns false on failure. */
export function writeBytes(fd: i32, ptr: usize, length: i32): bool {
  let done: i32 = 0;
  while (done < length) {
    store<u32>(iov, <u32>(ptr + done));
    store<u32>(iov, <u32>(length - done), 4);
    if (!check(wasi.fd_write(fd, iov, 1, slot))) return false;
    done += load<i32>(slot);
  }
  return true;
}

export function writeString(fd: i32, text: string): bool {
  const bytes = String.UTF8.encode(text);
  return writeBytes(fd, changetype<usize>(bytes), bytes.byteLength);
}

export function print(text: string): void {
  writeString(STDOUT, text);
}

export function println(text: string): void {
  writeString(STDOUT, text + "\n");
}

export function eprintln(text: string): void {
  writeString(STDERR, text + "\n");
}

/** Open a file relative to the current directory. Returns its fd, or -1. */
export function open(path: string, mode: i32): i32 {
  let oflags: i32 = 0;
  let fdFlags: i32 = 0;
  let rights: u64 = RIGHT_READ;
  if (mode == MODE_WRITE) {
    oflags = OFLAG_CREAT | OFLAG_TRUNC;
    rights = RIGHT_WRITE;
  } else if (mode == MODE_APPEND) {
    oflags = OFLAG_CREAT;
    fdFlags = FDFLAG_APPEND;
    rights = RIGHT_WRITE;
  }
  return openRaw(path, oflags, rights, fdFlags);
}

function openRaw(path: string, oflags: i32, rights: u64, fdFlags: i32): i32 {
  const name = String.UTF8.encode(path);
  const errno = wasi.path_open(
    FD_CWD,
    0,
    changetype<usize>(name),
    name.byteLength,
    oflags,
    rights,
    rights,
    fdFlags,
    slot,
  );
  return check(errno) ? load<i32>(slot) : -1;
}

/** Read up to `length` bytes. Returns the count, 0 at end of file, or -1. */
export function read(fd: i32, ptr: usize, length: i32): i32 {
  store<u32>(iov, <u32>ptr);
  store<u32>(iov, <u32>length, 4);
  return check(wasi.fd_read(fd, iov, 1, slot)) ? load<i32>(slot) : -1;
}

/** Close a file. A file that was written is saved now; false means that failed. */
export function close(fd: i32): bool {
  return check(wasi.fd_close(fd));
}

/**
 * Read one line from the command line, without its line end. Text printed before it
 * without a line end is shown as the prompt.
 */
export function readLine(): string {
  const chunk = memory.data(256);
  let bytes = new Array<u8>();
  for (;;) {
    const count = read(STDIN, chunk, 256);
    if (count <= 0) break;
    let done = false;
    for (let i = 0; i < count; i++) {
      const byte = load<u8>(chunk + i);
      if (byte == 10) {
        done = true;
        break;
      }
      bytes.push(byte);
    }
    if (done) break;
  }
  return String.UTF8.decodeUnsafe(bytes.dataStart, bytes.length);
}

export class Stat {
  isDir: bool = false;
  size: u64 = 0;
}

/** Look up a file or directory, or return null when it cannot be found. */
export function stat(path: string): Stat | null {
  const name = String.UTF8.encode(path);
  const errno = wasi.path_filestat_get(
    FD_CWD,
    0,
    changetype<usize>(name),
    name.byteLength,
    statBuffer,
  );
  if (!check(errno)) return null;
  const result = new Stat();
  result.isDir = load<u8>(statBuffer, 16) == FILETYPE_DIRECTORY;
  result.size = load<u64>(statBuffer, 32);
  return result;
}

export class DirEntry {
  name: string = "";
  isDir: bool = false;
}

/** List a directory ("" is the current one), or return null on failure. */
export function readDir(path: string): DirEntry[] | null {
  const fd = openRaw(path, OFLAG_DIRECTORY, RIGHT_READ, 0);
  if (fd < 0) return null;

  const entries = new Array<DirEntry>();
  let size: i32 = 4096;
  let buffer = heap.alloc(size);
  let cookie: u64 = 0;
  for (;;) {
    if (!check(wasi.fd_readdir(fd, buffer, size, cookie, slot))) {
      close(fd);
      return null;
    }
    const used = load<i32>(slot);
    let offset: i32 = 0;
    let complete: i32 = 0;
    while (offset + DIRENT_SIZE <= used) {
      const record = buffer + offset;
      const nameLength = load<i32>(record, 16);
      if (offset + DIRENT_SIZE + nameLength > used) break;
      const entry = new DirEntry();
      entry.name = String.UTF8.decodeUnsafe(record + DIRENT_SIZE, nameLength);
      entry.isDir = load<u8>(record, 20) == FILETYPE_DIRECTORY;
      entries.push(entry);
      cookie = load<u64>(record);
      offset += DIRENT_SIZE + nameLength;
      complete++;
    }
    if (used < size) break;
    // A full buffer without one whole entry means a name longer than it.
    if (complete == 0) {
      size *= 2;
      buffer = heap.realloc(buffer, size);
    }
  }
  close(fd);
  return entries;
}

export function makeDir(path: string): bool {
  const name = String.UTF8.encode(path);
  return check(wasi.path_create_directory(FD_CWD, changetype<usize>(name), name.byteLength));
}

/** Delete a file or an empty directory. */
export function remove(path: string): bool {
  const name = String.UTF8.encode(path);
  const ptr = changetype<usize>(name);
  let errno = wasi.path_unlink_file(FD_CWD, ptr, name.byteLength);
  if (errno == ERR_ISDIR) errno = wasi.path_remove_directory(FD_CWD, ptr, name.byteLength);
  return check(errno);
}

/** Block for the given number of milliseconds. */
export function sleep(ms: i32): void {
  memory.fill(pollBuffer, 0, 80);
  store<u32>(pollBuffer, 1, 16); // monotonic clock
  store<u64>(pollBuffer, <u64>ms * 1000000, 24);
  wasi.poll_oneoff(pollBuffer, pollBuffer + 48, 1, slot);
}

/** The last component of a path: "Work:a/b" gives "b". */
export function fileName(path: string): string {
  const cut = max(path.lastIndexOf("/"), path.lastIndexOf(":"));
  return path.substring(cut + 1);
}

/** Join a directory and a name with the right separator. */
export function joinPath(dir: string, name: string): string {
  if (dir == "" || dir.endsWith(":") || dir.endsWith("/")) return dir + name;
  return dir + "/" + name;
}

// Sound. A tune is text: notes by name or in Hertz with their length in milliseconds behind
// a colon ("C4:200 E4 440:100 -:50", "-" is a rest), words that set the sound of the notes
// that follow (square, triangle, sawtooth, sine, noise, sample0 to sample7), and "len:150"
// and "vol:50" for their length and volume. There are four channels, 0 to 3; a tune takes
// the place of the one that plays on its channel. Sound ends with the program.

/** Play a tune and wait until it is over. Returns false when the tune cannot be read. */
export function playTune(tune: string, channel: i32 = 0): bool {
  const text = String.UTF8.encode(tune);
  return check(wasi.sound_play(changetype<usize>(text), text.byteLength, channel, 1));
}

/** Start a tune and go on at once. Returns false when the tune cannot be read. */
export function startTune(tune: string, channel: i32 = 0): bool {
  const text = String.UTF8.encode(tune);
  return check(wasi.sound_play(changetype<usize>(text), text.byteLength, channel, 0));
}

/** End the tune on one channel, or on all (-1). */
export function stopSound(channel: i32 = -1): void {
  wasi.sound_stop(channel);
}

/**
 * Keep a sample under a number, 0 to 7, for notes that follow "sample<number>" in a tune:
 * `length` signed bytes from memory, recorded at `rate` values a second (1000 to 48000). It
 * sounds as recorded at 440 Hz (A4). A length of 0 forgets the sample.
 */
export function setSample(slot: i32, ptr: usize, length: i32, rate: i32, loop: bool = false): bool {
  return check(wasi.sound_sample(slot, ptr, length, rate, loop ? 1 : 0));
}

// Processes. The system's process table, to read only: what runs in every Shell, this
// program among it. A program cannot stop another.

/** One running process. */
export class Process {
  pid: i32 = 0;
  /** The number of the Shell it runs in. */
  shell: i32 = 0;
  /** "running", or what it waits for: "input", "window", "sound", "ai". */
  state: string = "";
  /** How long it has run. */
  seconds: i32 = 0;
  /** True for this program itself. */
  self: bool = false;
  /** "js", "wasm", "compile", "ask" or "do". */
  kind: string = "";
  command: string = "";
}

const PROC_BUFFER = 16 * 1024;

/** Every running process, oldest first; null when the system keeps no table. */
export function processes(): Process[] | null {
  const buffer = heap.alloc(PROC_BUFFER);
  if (!check(wasi.proc_list(buffer, PROC_BUFFER, slot))) {
    heap.free(buffer);
    return null;
  }
  const text = String.UTF8.decodeUnsafe(buffer, load<u32>(slot));
  heap.free(buffer);
  const result: Process[] = [];
  if (text.length == 0) return result;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const words = lines[i].split(" ", 7);
    if (words.length < 7) continue;
    const p = new Process();
    p.pid = I32.parseInt(words[0]);
    p.shell = I32.parseInt(words[1]);
    p.state = words[2];
    p.seconds = I32.parseInt(words[3]);
    p.self = words[4] == "1";
    p.kind = words[5];
    // The command is the rest of the line, blanks and all.
    let at = 0;
    for (let w = 0; w < 6; w++) at += words[w].length + 1;
    p.command = lines[i].substring(at);
    result.push(p);
  }
  return result;
}

// Pipelines. A program run as a stage of a Shell pipeline (`list | run Big.wasm | sort size`)
// reads the values the command before it handed on and writes values for the one after it.
// A value crosses as its JSON text: "{\"name\":\"a.txt\",\"size\":4}", "\"a line\"", "42".

const ERR_NOBUFS: i32 = 42;

/** The JSON text of the next value handed in; null at the end, and when nothing is piped in. */
export function readValue(): string | null {
  let size = 4096;
  while (true) {
    const buffer = heap.alloc(size);
    const errno = wasi.pipe_read(buffer, size, slot);
    const used = <i32>load<u32>(slot);
    if (errno == ERR_NOBUFS) {
      // The value is kept for the next call; try again with room enough.
      heap.free(buffer);
      size = used;
      continue;
    }
    if (!check(errno) || used == 0) {
      heap.free(buffer);
      return null;
    }
    const text = String.UTF8.decodeUnsafe(buffer, used);
    heap.free(buffer);
    return text;
  }
}

/**
 * Hand on one value, given as JSON text, to the command after this program. False when the
 * text is not JSON or nothing takes values from this program.
 */
export function writeValue(json: string): bool {
  const bytes = String.UTF8.encode(json);
  return check(wasi.pipe_write(changetype<usize>(bytes), bytes.byteLength));
}
