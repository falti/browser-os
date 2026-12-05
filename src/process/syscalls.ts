import { AiError, checkRequest, type CheckedRequest } from '../ai/service';
import { FsError, resolvePath, type FileSystem } from '../fs';
import { checkChannel, checkSample, checkSlot, checkStart, checkTune, SoundError, type Note, type Sample } from '../sound/tune';
import { copyValue, ValueError, type Value } from '../shell/value';
import type { ProcessInfo } from './table';
import { GadgetError, parseContent, parseTitle, parseWindowSpec, type Gadget, type WindowEvent, type WindowSpec } from './gadgets';

/** A system call that was made wrongly: unknown name, or arguments of the wrong kind. */
export class SyscallError extends Error {
  readonly code = 'bad-call';

  constructor(message: string) {
    super(message);
    this.name = 'SyscallError';
  }
}

/**
 * The window system as one program sees it. Windows are named by numbers that mean nothing
 * outside this program. What is handed in here has been checked already.
 */
export interface WindowHost {
  /** Opens a window and returns its number. Throws SyscallError when the program has too many. */
  open(spec: WindowSpec): number;
  /** False when there is no such window (any more). */
  setContent(id: number, content: Gadget[]): boolean;
  setTitle(id: number, title: string): boolean;
  close(id: number): void;
  /** The next thing that happens in the window; `{ type: 'close' }` for one that is gone. */
  nextEvent(id: number): Promise<WindowEvent>;
}

/**
 * The sound system as one program has it: its own samples, and tunes that end with it.
 * What is handed in here has been checked already.
 */
export interface SoundHost {
  /**
   * Starts a tune on a channel, at once or `delay` milliseconds from now; the promise is
   * fulfilled when the tune is over or was ended.
   */
  play(notes: Note[], channel: number, delay?: number): Promise<void>;
  /** Ends the program's tune on one channel, or on all. */
  stop(channel?: number): void;
  /** Keeps a sample under a number for later notes; null forgets it. */
  setSample(slot: number, sample: Sample | null): void;
}

/**
 * The language model as one program has it: an answer that ends with the program. What is
 * handed in here has been checked already.
 */
export interface AiHost {
  /** Resolves with the whole answer; rejects with an AiError. */
  ask(request: CheckedRequest): Promise<string>;
}

/**
 * A program's place in a Shell pipeline: the values the command before it handed on, and
 * where the values it writes go. What is handed in here has been checked already.
 */
export interface PipeHost {
  /** The next values handed in, at most `max`; none at the end. */
  read(max: number): Value[];
  write(values: Value[]): void;
}

/** A pipe that hands out `input` in order and gives what is written to `write`. */
export function pipeOf(input: readonly Value[], write: (values: Value[]) => void): PipeHost {
  let next = 0;
  return {
    read: (max) => {
      const values = input.slice(next, next + max);
      next += values.length;
      return values;
    },
    write,
  };
}

/** At most this many values in one pipe.read or pipe.write call. */
export const MAX_PIPE_BATCH = 1000;
/** About how much data one pipe.write call may carry (see copyValue). */
const MAX_PIPE_WRITE = 1024 * 1024;
/** And all of a program's writes together. */
const MAX_PIPE_TOTAL = 16 * 1024 * 1024;
/** At most this many values from one program. */
const MAX_PIPE_VALUES = 100_000;

/** What a running program is given by the system around it. */
export interface ProcessEnv {
  fs: FileSystem;
  /** The directory relative paths start from, absolute. */
  cwd: string;
  /** Shows text in the program's window. */
  print(text: string): void;
  /** Asks the user for a line of text. */
  input(prompt: string): Promise<string>;
  /** Runs a Shell command line and returns what it printed and whether it worked. */
  system(line: string): { output: string; ok: boolean };
  /** Without it, programs cannot open windows. */
  windows?: WindowHost;
  /** Without it, programs cannot make sound. */
  sound?: SoundHost;
  /** Without it, programs cannot ask the language model. */
  ai?: AiHost;
  /** The title of a window that names none; usually the program's name. */
  name?: string;
  /** The process table, to read. Without it, programs cannot list the processes. */
  processes?(): ProcessInfo[];
  /** The program's own process number, to mark it in that list. */
  pid?: number;
  /** Its place in a pipeline. Without it, it reads nothing and cannot write. */
  pipe?: PipeHost;
}

/**
 * File contents as bytes. They come out of the sandbox as a copy, possibly made in another
 * realm, so the test is by tag and not by `instanceof`, and what is used is a fresh copy.
 */
const bytes = (value: unknown, what: string): Uint8Array => {
  if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== '[object Uint8Array]') {
    throw new SyscallError(`${what} must be a Uint8Array`);
  }
  return new Uint8Array(value as Uint8Array);
};

/** The most text one print call may carry; more is cut off. */
const MAX_PRINT = 64 * 1024;

const text = (value: unknown, what: string): string => {
  if (typeof value !== 'string') throw new SyscallError(`${what} must be a string`);
  return value;
};

const flag = (value: unknown, what: string): boolean => {
  if (value !== undefined && typeof value !== 'boolean') throw new SyscallError(`${what} must be true or false`);
  return value === true;
};

/**
 * The system calls: everything a program can ask of the OS, by name. This is the wall on the
 * OS side. Calls arrive from the sandbox as untrusted data; a name that is not in this table
 * does nothing, and every argument is checked before it is used. Results are plain data.
 *
 * Paths may be relative to the program's current directory.
 */
export function createSyscalls(env: ProcessEnv): (name: string, args: unknown[]) => unknown {
  const path = (value: unknown, what = 'path') => resolvePath(text(value, what), env.cwd);
  const { fs } = env;
  const windows = (): WindowHost => {
    if (!env.windows) throw new SyscallError('No window system');
    return env.windows;
  };
  const windowId = (value: unknown): number => {
    if (!Number.isSafeInteger(value)) throw new SyscallError('window must be a number');
    return value as number;
  };
  const sound = (): SoundHost => {
    if (!env.sound) throw new SyscallError('No sound system');
    return env.sound;
  };
  const ai = (): AiHost => {
    if (!env.ai) throw new SyscallError('No language model in this system');
    return env.ai;
  };
  /** What the program's writes to its pipe have cost so far. */
  let piped = 0;
  let pipedValues = 0;
  const mustBeOpen = (there: boolean) => {
    if (!there) throw new SyscallError('The window is closed');
  };

  const table: Record<string, (...args: unknown[]) => unknown> = {
    print: (value) => env.print(text(value, 'text').slice(0, MAX_PRINT)),
    input: (prompt = '') => env.input(text(prompt, 'prompt').slice(0, 1024)),
    system: (line) => {
      const { output, ok } = env.system(text(line, 'command line'));
      return { output, ok };
    },

    'fs.readFile': (p) => fs.readFile(path(p)),
    'fs.writeFile': (p, content, append) => fs.writeFile(path(p), text(content, 'content'), { append: flag(append, 'append') }),
    'fs.readBytes': (p) => fs.readBytes(path(p)),
    'fs.writeBytes': (p, content, append) => fs.writeBytes(path(p), bytes(content, 'content'), { append: flag(append, 'append') }),
    'fs.readDir': (p = '') => fs.readDir(path(p)).map((stat) => ({ ...stat })),
    'fs.stat': (p) => ({ ...fs.stat(path(p)) }),
    'fs.exists': (p) => fs.exists(path(p)),
    'fs.makeDir': (p, parents) => fs.makeDir(path(p), { parents: flag(parents, 'parents') }),
    'fs.remove': (p, recursive) => fs.remove(path(p), { recursive: flag(recursive, 'recursive') }),
    'fs.rename': (from, to) => fs.rename(path(from, 'from'), path(to, 'to')),
    'fs.copy': (from, to, recursive) => fs.copy(path(from, 'from'), path(to, 'to'), { recursive: flag(recursive, 'recursive') }),

    'win.open': (spec) => windows().open(parseWindowSpec(spec, env.name ?? 'Program')),
    'win.set': (id, content) => mustBeOpen(windows().setContent(windowId(id), parseContent(content))),
    'win.title': (id, title) => mustBeOpen(windows().setTitle(windowId(id), parseTitle(title))),
    'win.event': (id) => windows().nextEvent(windowId(id)),
    'win.close': (id) => windows().close(windowId(id)),

    // A tune is text or a list of notes; with `wait` the answer comes when it is over.
    // `at` is the time of day at which the tune is to begin, for a program that keeps time.
    'sound.play': (tune, channel, wait, at) => {
      const over = sound().play(checkTune(tune), checkChannel(channel), checkStart(at, Date.now()));
      return flag(wait, 'wait') ? over : undefined;
    },
    'sound.stop': (channel) => sound().stop(channel === undefined ? undefined : checkChannel(channel)),
    'sound.sample': (slot, data, rate, loop) =>
      sound().setSample(checkSlot(slot), data === null ? null : checkSample(data, rate, loop)),

    // Text in, text out: a conversation of bounded length, and an answer of at most
    // AI_LIMITS.maxTokens tokens.
    'ai.ask': (request) => ai().ask(checkRequest(request)),

    // A pipeline: values in from the command before, values out to the one after. They are
    // JSON data only, copied on the way out of the sandbox, within limits of size and depth.
    'pipe.read': (max = 100) => {
      if (!Number.isInteger(max) || (max as number) < 1 || (max as number) > MAX_PIPE_BATCH) {
        throw new SyscallError(`max must be a number from 1 to ${MAX_PIPE_BATCH}`);
      }
      return env.pipe ? env.pipe.read(max as number) : [];
    },
    'pipe.write': (values) => {
      if (!env.pipe) throw new SyscallError('pipe.write: Nothing takes values from this program');
      if (!Array.isArray(values) || values.length > MAX_PIPE_BATCH) throw new SyscallError(`values must be a list of at most ${MAX_PIPE_BATCH}`);
      if (pipedValues + values.length > MAX_PIPE_VALUES) throw new SyscallError(`pipe.write: More than ${MAX_PIPE_VALUES} values`);
      const budget = { size: Math.min(MAX_PIPE_WRITE, MAX_PIPE_TOTAL - piped) };
      const start = budget.size;
      let copies: Value[];
      try {
        copies = values.map((value) => copyValue(value, budget));
      } catch (e) {
        if (e instanceof ValueError) throw new SyscallError(`pipe.write: ${e.message}`);
        throw e;
      }
      piped += start - budget.size;
      pipedValues += copies.length;
      env.pipe.write(copies);
    },

    // Read only: a program learns what runs, but cannot stop anything through this table.
    'proc.list': () => {
      if (!env.processes) throw new SyscallError('No process table');
      return env.processes().map((p) => ({ ...p, self: p.pid === env.pid }));
    },
  };

  return (name, args) => {
    const call = Object.hasOwn(table, name) ? table[name] : undefined;
    if (!call) throw new SyscallError(`${name}: Unknown system call`);
    return call(...args);
  };
}

/** The names of all system calls, for documentation and tests. */
export const SYSCALL_NAMES = [
  'print',
  'input',
  'system',
  'fs.readFile',
  'fs.writeFile',
  'fs.readBytes',
  'fs.writeBytes',
  'fs.readDir',
  'fs.stat',
  'fs.exists',
  'fs.makeDir',
  'fs.remove',
  'fs.rename',
  'fs.copy',
  'win.open',
  'win.set',
  'win.title',
  'win.event',
  'win.close',
  'sound.play',
  'sound.stop',
  'sound.sample',
  'ai.ask',
  'proc.list',
  'pipe.read',
  'pipe.write',
] as const;

/** How a failed call is told to the program: a code it can test and a message to show. */
export function describeFailure(e: unknown): { code: string; message: string } | null {
  if (e instanceof FsError || e instanceof SyscallError || e instanceof GadgetError || e instanceof SoundError || e instanceof AiError) return { code: e.code, message: e.message };
  return null;
}
