import { FsError, resolvePath, type FileSystem } from '../fs';

/** A system call that was made wrongly: unknown name, or arguments of the wrong kind. */
export class SyscallError extends Error {
  readonly code = 'bad-call';

  constructor(message: string) {
    super(message);
    this.name = 'SyscallError';
  }
}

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
}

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

  const table: Record<string, (...args: unknown[]) => unknown> = {
    print: (value) => env.print(text(value, 'text').slice(0, MAX_PRINT)),
    input: (prompt = '') => env.input(text(prompt, 'prompt').slice(0, 1024)),
    system: (line) => {
      const { output, ok } = env.system(text(line, 'command line'));
      return { output, ok };
    },

    'fs.readFile': (p) => fs.readFile(path(p)),
    'fs.writeFile': (p, content, append) => fs.writeFile(path(p), text(content, 'content'), { append: flag(append, 'append') }),
    'fs.readDir': (p = '') => fs.readDir(path(p)).map((stat) => ({ ...stat })),
    'fs.stat': (p) => ({ ...fs.stat(path(p)) }),
    'fs.exists': (p) => fs.exists(path(p)),
    'fs.makeDir': (p, parents) => fs.makeDir(path(p), { parents: flag(parents, 'parents') }),
    'fs.remove': (p, recursive) => fs.remove(path(p), { recursive: flag(recursive, 'recursive') }),
    'fs.rename': (from, to) => fs.rename(path(from, 'from'), path(to, 'to')),
    'fs.copy': (from, to, recursive) => fs.copy(path(from, 'from'), path(to, 'to'), { recursive: flag(recursive, 'recursive') }),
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
  'fs.readDir',
  'fs.stat',
  'fs.exists',
  'fs.makeDir',
  'fs.remove',
  'fs.rename',
  'fs.copy',
] as const;

/** How a failed call is told to the program: a code it can test and a message to show. */
export function describeFailure(e: unknown): { code: string; message: string } | null {
  if (e instanceof FsError || e instanceof SyscallError) return { code: e.code, message: e.message };
  return null;
}
