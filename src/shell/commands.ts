import { FsError, isInside, resolvePath, type FileSystem, type Stat } from '../fs';
import { decodePcm, pcmFormat, recordingLength } from '../sound/pcm';
import { parseTune, SoundError, type Note, type Sample } from '../sound/tune';
import { formatEntry, type LogLevel, type SysLog } from '../syslog';
import { formatDate, formatDateWithDay, formatRunTime } from './date';
import type { AiMode } from './shell';
import { quote, type Token } from './tokenize';
import { compareValues, compileExpression, ExprError, parseBlock, truthy, type Scope } from './expr';
import { findTopic, guidePrompt, machineFacts, TOPICS } from './guide';
import { cellText, field, formatRecord, formatTable, isRecord, numberField, type JsonRecord, type Value, type View } from './value';

/** A failure the user caused: shown as text, never a crash. */
export class ShellError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShellError';
  }
}

/** The sound system, as far as the Shell uses it. The system's `Sound` is one. */
export interface ShellSound {
  /** Starts a tune on the first channel and returns at once. */
  play(notes: Note[]): unknown;
  /** Starts a recording on the first channel and returns at once. */
  playSample(sample: Sample): unknown;
  beep(): void;
  /** Ends every tune. */
  stop(): void;
  readonly on: boolean;
  /** 0 to 100. */
  readonly volume: number;
  setOn(on: boolean): void;
  setVolume(volume: number): void;
}

/** One turn of a conversation with the language model. */
export interface ShellChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** The language model, as far as the Shell uses it. */
export interface ShellAi {
  /** The models that can be installed, and where each stands. */
  list(): { id: string; name: string; size: string; licence: string; state: string; active: boolean }[];
}

/** One running process, as `ps` shows it. */
export interface ShellProcess {
  pid: number;
  /** The number of the Shell it runs in, or that it is; 0 for the Workbench. */
  shell: number;
  /** What runs: "workbench", "shell", "js", "wasm", ... */
  kind?: string;
  /** Worded already: "running", "input", "window", ... */
  state: string;
  /** In milliseconds since 1970. */
  started: number;
  command: string;
  calls: number;
  lines: number;
  windows: number;
  channels: number;
}

/** The process table, as far as the Shell uses it. */
export interface ShellProcesses {
  list(): ShellProcess[];
  /** Stops a process as Ctrl+C in its Shell would. False when there is no such process. */
  kill(pid: number): boolean;
}

/** Things only the window around a Shell can do. Each may throw ShellError to refuse. */
/** Names of the well-known ports, for `net`. */
const PORT_NAMES: Record<number, string> = { 7: 'echo', 517: 'talk' };

export interface ShellHost {
  /** Without it, the Shell is silent: `beep`, `play` and `sound` refuse. */
  sound?: ShellSound;
  /** Opens another Shell window. */
  newShell?(): void;
  /** Closes this Shell's window. */
  exit?(): void;
  /** Opens the text editor on a file, given as an absolute path. The file need not exist yet. */
  edit?(path: string): void;
  /** Opens the hex editor on `path` (absolute), which may be a file of any kind or not exist yet. */
  hex?(path: string): void;
  /**
   * Starts a program in this Shell's window. `path` is absolute, `source` the text of a
   * JavaScript program or the bytes of a WebAssembly one, `args` the words after its name.
   * Returns at once; the program runs on. When it has ended, the host must call the Shell's
   * resume(). `pipe` is its place in the line: the values handed in, and where the values it
   * writes go (to the commands after it, or to be shown when it has ended).
   */
  runProgram?(path: string, source: string | Uint8Array, args: string[], pipe?: ShellPipe): void;
  /**
   * Starts the compilation of the source file `source` into the program `output` (both
   * absolute) in this Shell's window. Returns at once; when the compiler has ended, the host
   * must call the Shell's resume(), as after a program.
   */
  compile?(source: string, output: string): void;
  /** Without it, `ai` and `ask` refuse. */
  ai?: ShellAi;
  /**
   * Starts an answer of the language model in this Shell's window. Throws ShellError at once
   * when no model is installed. Returns at once; when the answer is over, the host must call
   * the Shell's resume(), as after a program.
   */
  ask?(messages: ShellChatMessage[]): void;
  /**
   * Has the language model turn a request in plain words into command lines and runs them
   * in this Shell (see do.ts), in this Shell's window. With `confirm`, lines that destroy
   * something are agreed to first. Returns at once; when it is over, the host must call the
   * Shell's resume(), as after a program.
   */
  do?(request: string, options: { confirm: boolean }): void;
  /** Without it, `ps` and `kill` refuse. */
  processes?: ShellProcesses;
  /** Without it, `net`, `ping` and `talk` refuse. */
  net?: ShellNet;
  /**
   * Starts `ping` (count packets to the echo service of `target`, or of every machine for
   * `*`) in this Shell's window. Returns at once; when it is over, the host must call the
   * Shell's resume(), as after a program.
   */
  ping?(target: string, count: number): void;
  /** Starts a `talk` with `target` in this Shell's window; over when stopped (Ctrl+C). */
  talk?(target: string): void;
}

/** What `net` shows of this machine's network. */
export interface ShellNet {
  machine: string;
  links(): string[];
  ports(): number[];
}

export interface CommandContext {
  fs: FileSystem;
  /** The current directory, absolute. Assigning it changes directory. */
  cwd: string;
  /** Whether the Shell takes plain language; assigning it switches. */
  aiMode: AiMode;
  /** Adds one line (or several, separated by newlines) to the output: a string value for each. */
  print(text: string): void;
  /** Hands a value on: to the next command of the line, or to the window or file at its end. */
  emit(value: Value): void;
  /** How the values given are shown if they reach the end of the line unchanged; see View. */
  setView(view: View | undefined): void;
  /** The values of the command before this one in the line; empty for the first. */
  input: readonly Value[];
  /** The view those came with, for a command that hands them on in the same shape. */
  inputView: View | undefined;
  /** The variables at hand: the Shell's, or a script's. Blocks see them after the item's fields. */
  scope: Scope;
  /** `$( line )` inside a block: the values of a command line. */
  values(line: string, scope: Scope): Value[];
  /** A message for the window alone: never handed on, never written to a file by `>`. */
  note(text: string): void;
  /** Asks the window to clear its scrollback. */
  clear(): void;
  /** What the surrounding window system offers; empty when there is none. */
  host: ShellHost;
  /** The system log, if there is one. */
  log: SysLog | undefined;
  /** The system time, in milliseconds since 1970. */
  now(): number;
  /** Runs each line of `text` as a command and stops at the first that fails. False if one did. */
  runScript(text: string): boolean;
  /**
   * Starts a program (JavaScript text or WebAssembly bytes) in the Shell's window and
   * returns at once. A script that does this waits there until the program has ended, and so
   * do the commands after it in the line, which then get what it wrote.
   */
  runProgram(path: string, source: string | Uint8Array, args: string[]): void;
  /** Starts the compiler in the Shell's window and returns at once; a script waits as for a program. */
  compile(source: string, output: string): void;
  /** Starts an answer of the language model in the Shell's window; a script waits as for a program. */
  ask(messages: ShellChatMessage[]): void;
  /** Turns a request in plain words into command lines and runs them; a script waits as for a program. */
  do(request: string): void;
  /** Starts `ping` in the Shell's window; a script waits as for a program. */
  ping(target: string, count: number): void;
  /** Starts `talk` in the Shell's window; a script waits until it is stopped. */
  talk(target: string): void;
}

/** A program's end of a pipeline. */
export interface ShellPipe {
  /** The values the command before it handed on. */
  input: readonly Value[];
  /** What it writes, already checked. */
  write(values: Value[]): void;
}

export interface Command {
  usage: string;
  summary: string;
  /** Throws FsError or ShellError to fail with a message; returns false if it already printed one. */
  run(ctx: CommandContext, args: Token[]): boolean | void;
}

/** Removes every unquoted keyword in `words` (case-insensitive) and reports whether one was there. */
function takeKeyword(args: Token[], ...words: string[]): boolean {
  let found = false;
  for (let i = args.length - 1; i >= 0; i--) {
    const arg = args[i]!;
    if (!arg.quoted && words.includes(arg.text.toLowerCase())) {
      args.splice(i, 1);
      found = true;
    }
  }
  return found;
}

/**
 * The work of `compile` and `assemble`: a source file with the ending `ext` becomes a .wasm
 * program, beside the source unless told otherwise, and in a directory that is named.
 */
function translate(ctx: CommandContext, args: Token[], command: string, ext: string): void {
  takeKeyword(args, 'to');
  const [from, to] = expect(args, 1, 2);
  const source = ctx.fs.realPath(resolvePath(from!, ctx.cwd));
  if (ctx.fs.stat(source).type !== 'file') throw new FsError('not-file', from);
  const ending = new RegExp(`\\.${ext}$`, 'i');
  if (!ending.test(source)) throw new ShellError(`${command}: The source must be a .${ext} file`);
  const name = source.slice(Math.max(source.lastIndexOf('/'), source.lastIndexOf(':')) + 1);
  const program = name.replace(ending, '.wasm');
  let output = resolvePath(to ?? program, to === undefined ? resolvePath('/', source) : ctx.cwd);
  if (ctx.fs.exists(output) && ctx.fs.stat(output).type === 'dir') output = resolvePath(program, output);
  ctx.compile(source, output);
}

/** Runs what may refuse a tune or a volume, and words the refusal as the command's own. */
function sounding<T>(command: string, action: () => T): T {
  try {
    return action();
  } catch (e) {
    if (e instanceof SoundError) throw new ShellError(`${command}: ${e.message}`);
    throw e;
  }
}

/** Removes Unix-style flags ("-rf") and returns their letters. Quote a name that starts with a dash. */
function takeFlags(args: Token[]): string {
  let letters = '';
  for (let i = args.length - 1; i >= 0; i--) {
    const arg = args[i]!;
    if (!arg.quoted && /^-[a-z]+$/i.test(arg.text)) {
      letters += arg.text.slice(1).toLowerCase();
      args.splice(i, 1);
    }
  }
  return letters;
}

function expect(args: Token[], min: number, max = Infinity): string[] {
  if (args.length < min) throw new ShellError('Required argument missing');
  if (args.length > max) throw new ShellError('Too many arguments');
  return args.map((a) => a.text);
}

/** "512K" below one megabyte, "2.0M" from there on. */
function formatSize(bytes: number): string {
  const kb = bytes / 1024;
  return kb < 1024 ? `${Math.ceil(kb)}K` : `${(kb / 1024).toFixed(1)}M`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const PROTECTION_BITS = 'hsparwed';

/**
 * The `{ ... }` block among the arguments, taken out and made a function of the item at hand.
 * Its errors, in parsing or later, are the command's. Null when there is none.
 */
function takeBlock(ctx: CommandContext, args: Token[], command: string): ((item: Value) => Value) | null {
  const i = args.findIndex((arg) => arg.block);
  if (i < 0) return null;
  const [token] = args.splice(i, 1);
  const worded = (e: unknown): never => {
    if (e instanceof ExprError) throw new ShellError(`${command}: ${e.message}`);
    throw e;
  };
  try {
    const run = compileExpression(parseBlock(token!.text), { now: ctx.now, scope: ctx.scope, command: ctx.values });
    return (item) => {
      try {
        return run(item);
      } catch (e) {
        return worded(e);
      }
    };
  } catch (e) {
    return worded(e);
  }
}

/** Like takeBlock, but a block there must be: `example` shows how one is written. */
function needBlock(ctx: CommandContext, args: Token[], command: string, example: string): (item: Value) => Value {
  const block = takeBlock(ctx, args, command);
  if (!block) throw new ShellError(`${command}: Put the expression in { }, as in ${example}`);
  return block;
}

/** A field of a value, or null: what a name in `select`, `sort` and `group` stands for. */
function fieldOf(value: Value, name: string): Value {
  return isRecord(value) && Object.hasOwn(value, name) ? value[name]! : null;
}

/**
 * The keys of `sort`, `group` and `measure`, in the order given: a field's name, or a block.
 * Names may also be separated by commas.
 */
function takeKeys(ctx: CommandContext, args: Token[], command: string): ((item: Value) => Value)[] {
  const keys: ((item: Value) => Value)[] = [];
  while (args.length > 0) {
    if (args[0]!.block) {
      keys.push(takeBlock(ctx, args, command)!);
      continue;
    }
    for (const name of args.shift()!.text.split(',')) if (name !== '') keys.push((item) => fieldOf(item, name));
  }
  return keys;
}

/** A whole number from an argument, at least 0. */
function count(word: string | undefined, fallback: number): number {
  if (word === undefined) return fallback;
  if (!/^\d+$/.test(word)) throw new ShellError(`${word}: Not a number`);
  return Number(word);
}

/** A file or directory as a record: what `dir`, `list` and `stat` hand on. */
function fileRecord(stat: Stat, path: string): JsonRecord {
  return {
    name: stat.name,
    type: stat.type,
    size: stat.size,
    protection: stat.protection,
    modified: stat.modified,
    binary: stat.binary === true,
    path,
  };
}

/** The entries of a directory as records, or the one file `target` names. */
function entryRecords(ctx: CommandContext, target: string): JsonRecord[] {
  const path = ctx.fs.realPath(resolvePath(target, ctx.cwd));
  const stat = ctx.fs.stat(path);
  if (stat.type !== 'dir') return [fileRecord(stat, path)];
  const inside = path.endsWith(':') ? path : `${path}/`;
  return ctx.fs.readDir(path).map((entry) => fileRecord(entry, `${inside}${entry.name}`));
}

/** How `dir` shows its records: directories first, then the files in two columns. */
const dirView: View = (values) => {
  const lines = values.filter((v) => field(v, 'type') === 'dir').map((v) => `     ${field(v, 'name')} (dir)`);
  const files = values.filter((v) => field(v, 'type') !== 'dir').map((v) => field(v, 'name'));
  for (let i = 0; i < files.length; i += 2) lines.push(`  ${files[i]!.padEnd(32)} ${files[i + 1] ?? ''}`.trimEnd());
  return lines;
};

/** How `stat` shows its records: "key : value" lines, the date worded, a blank line between. */
const statView: View = (values) =>
  values.flatMap((value, i) => [
    ...(i > 0 ? [''] : []),
    ...(isRecord(value) ? formatRecord(value, { modified: (v) => (typeof v === 'number' ? formatDate(v) : cellText(v)) }) : [cellText(value)]),
  ]);

/** How `list` shows its records: a line each with size, protection and date, then a sum. */
const listView: View = (values) => {
  if (values.length === 0) return [];
  let files = 0;
  let bytes = 0;
  const lines = values.map((v) => {
    const dir = field(v, 'type') === 'dir';
    if (!dir) {
      files++;
      bytes += numberField(v, 'size');
    }
    const size = dir ? 'Dir' : String(numberField(v, 'size'));
    return `${field(v, 'name').padEnd(24)} ${size.padStart(8)} ${field(v, 'protection')} ${formatDate(numberField(v, 'modified'))}`;
  });
  const dirs = values.length - files;
  lines.push(`${plural(files, 'file', 'files')} - ${plural(dirs, 'directory', 'directories')} - ${plural(bytes, 'byte', 'bytes')}`);
  return lines;
};

export const COMMANDS = new Map<string, Command>(
  Object.entries({
    dir: {
      usage: 'dir [path]',
      summary: 'Show the names in a directory (a record for each)',
      run(ctx, args) {
        const [target = ''] = expect(args, 0, 1);
        for (const entry of entryRecords(ctx, target)) ctx.emit(entry);
        ctx.setView(dirView);
      },
    },

    list: {
      usage: 'list [path]',
      summary: 'Show names with size, protection and date (a record for each)',
      run(ctx, args) {
        const [target = ''] = expect(args, 0, 1);
        const entries = entryRecords(ctx, target);
        if (entries.length === 0) ctx.note(`Directory "${ctx.fs.realPath(resolvePath(target, ctx.cwd))}" is empty`);
        for (const entry of entries) ctx.emit(entry);
        ctx.setView(listView);
      },
    },

    stat: {
      usage: 'stat <name> [...]',
      summary: 'Show what is known of files and directories (a record for each)',
      run(ctx, args) {
        for (const name of expect(args, 1)) ctx.emit(fileRecord(ctx.fs.stat(resolvePath(name, ctx.cwd)), ctx.fs.realPath(resolvePath(name, ctx.cwd))));
        ctx.setView(statView);
      },
    },

    tojson: {
      usage: 'tojson [-c]',
      summary: 'Turn the values handed in into JSON text; -c on one line',
      run(ctx, args) {
        const compact = takeFlags(args).includes('c');
        expect(args, 0, 0);
        const value = ctx.input.length === 1 ? ctx.input[0]! : ctx.input;
        ctx.print(compact ? JSON.stringify(value) : JSON.stringify(value, null, 2));
      },
    },

    where: {
      usage: 'where { condition }',
      summary: 'Keep the values for which the condition holds: list | where { size > 1000 }',
      run(ctx, args) {
        const test = needBlock(ctx, args, 'where', 'where { size > 1000 }');
        expect(args, 0, 0);
        for (const value of ctx.input) if (truthy(test(value))) ctx.emit(value);
        ctx.setView(ctx.inputView);
      },
    },

    each: {
      usage: 'each { expression }',
      summary: 'Hand on the expression for each value: list | each { name }',
      run(ctx, args) {
        const map = needBlock(ctx, args, 'each', 'each { name.toUpperCase() }');
        expect(args, 0, 0);
        for (const value of ctx.input) ctx.emit(map(value));
      },
    },

    select: {
      usage: 'select <field> [...]',
      summary: 'Keep these fields of each record: list | select name, size',
      run(ctx, args) {
        const names = expect(args, 1).flatMap((word) => word.split(',')).filter((name) => name !== '');
        if (names.length === 0) throw new ShellError('Required argument missing');
        for (const value of ctx.input) ctx.emit(Object.fromEntries(names.map((name) => [name, fieldOf(value, name)])) as JsonRecord);
      },
    },

    sort: {
      usage: 'sort [-r] [<field> | { expression }] [...]',
      summary: 'Sort the values, by fields or expressions; -r turns the order round',
      run(ctx, args) {
        const reverse = takeFlags(args).includes('r');
        const keys = takeKeys(ctx, args, 'sort');
        const rows = ctx.input.map((value) => ({ value, keys: keys.length ? keys.map((key) => key(value)) : [value] }));
        rows.sort((a, b) => {
          for (let i = 0; i < a.keys.length; i++) {
            const order = compareValues(a.keys[i]!, b.keys[i]!);
            if (order !== 0) return reverse ? -order : order;
          }
          return 0;
        });
        for (const row of rows) ctx.emit(row.value);
        ctx.setView(ctx.inputView);
      },
    },

    first: {
      usage: 'first [count]',
      summary: 'Keep the first values (1 if not told)',
      run(ctx, args) {
        const [n] = expect(args, 0, 1);
        for (const value of ctx.input.slice(0, count(n, 1))) ctx.emit(value);
        ctx.setView(ctx.inputView);
      },
    },

    last: {
      usage: 'last [count]',
      summary: 'Keep the last values (1 if not told)',
      run(ctx, args) {
        const [n] = expect(args, 0, 1);
        const keep = count(n, 1);
        for (const value of keep === 0 ? [] : ctx.input.slice(-keep)) ctx.emit(value);
        ctx.setView(ctx.inputView);
      },
    },

    count: {
      usage: 'count',
      summary: 'Count the values handed in',
      run(ctx, args) {
        expect(args, 0, 0);
        ctx.emit(ctx.input.length);
      },
    },

    group: {
      usage: 'group <field> | { expression }',
      summary: 'Gather the values by a field or expression: a record with name, count and items for each',
      run(ctx, args) {
        const keys = takeKeys(ctx, args, 'group');
        if (keys.length !== 1) throw new ShellError(keys.length ? 'Too many arguments' : 'Required argument missing');
        const groups = new Map<string, { name: Value; items: Value[] }>();
        for (const value of ctx.input) {
          const name = keys[0]!(value);
          const id = JSON.stringify(name);
          const group = groups.get(id) ?? { name, items: [] };
          group.items.push(value);
          groups.set(id, group);
        }
        for (const { name, items } of groups.values()) ctx.emit({ name, count: items.length, items });
        ctx.setView((values) => (values.length ? formatTable(values.map((v) => ({ count: fieldOf(v, 'count'), name: fieldOf(v, 'name') }))) : []));
      },
    },

    measure: {
      usage: 'measure [<field> | { expression }]',
      summary: 'Count the values, and sum, average, min and max of their numbers: list | measure size',
      run(ctx, args) {
        const keys = takeKeys(ctx, args, 'measure');
        if (keys.length > 1) throw new ShellError('Too many arguments');
        const key = keys[0] ?? ((value: Value) => value);
        const numbers = ctx.input.map(key).filter((n): n is number => typeof n === 'number');
        const sum = numbers.reduce((a, b) => a + b, 0);
        ctx.emit({
          count: ctx.input.length,
          sum,
          average: numbers.length ? sum / numbers.length : null,
          min: numbers.length ? numbers.reduce((a, b) => Math.min(a, b)) : null,
          max: numbers.length ? numbers.reduce((a, b) => Math.max(a, b)) : null,
        });
      },
    },

    fromjson: {
      usage: 'fromjson [file]',
      summary: 'Read JSON text (handed in, or from a file) as values; an array gives its items',
      run(ctx, args) {
        const [name] = expect(args, 0, 1);
        let text: string;
        if (name !== undefined) {
          const path = resolvePath(name, ctx.cwd);
          if (ctx.fs.stat(path).binary) throw new FsError('not-text', name);
          text = ctx.fs.readFile(path);
        } else {
          if (ctx.input.some((value) => typeof value !== 'string')) throw new ShellError('fromjson: What is handed in must be text');
          text = ctx.input.join('\n');
        }
        if (text.trim() === '') return;
        let value: Value;
        try {
          value = JSON.parse(text) as Value;
        } catch (e) {
          throw new ShellError(`fromjson: ${(e as Error).message}`);
        }
        for (const item of Array.isArray(value) ? value : [value]) ctx.emit(item);
      },
    },

    cd: {
      usage: 'cd [path]',
      summary: 'Change the current directory, or show it',
      run(ctx, args) {
        const [target] = expect(args, 0, 1);
        if (target === undefined) {
          ctx.print(ctx.cwd);
          return;
        }
        const path = resolvePath(target, ctx.cwd);
        if (ctx.fs.stat(path).type !== 'dir') throw new FsError('not-dir', target);
        ctx.cwd = ctx.fs.realPath(path);
      },
    },

    makedir: {
      usage: 'makedir <name> [...]',
      summary: 'Create directories',
      run(ctx, args) {
        const parents = takeFlags(args).includes('p');
        for (const name of expect(args, 1)) {
          ctx.fs.makeDir(resolvePath(name, ctx.cwd), { parents });
        }
      },
    },

    delete: {
      usage: 'delete <name> [...] [all]',
      summary: 'Delete files and directories; "all" includes contents',
      run(ctx, args) {
        const flags = takeFlags(args);
        const recursive = takeKeyword(args, 'all') || flags.includes('r');
        for (const name of expect(args, 1)) {
          const path = resolvePath(name, ctx.cwd);
          if (isInside(ctx.cwd, path)) throw new FsError('in-use', name);
          ctx.fs.remove(path, { recursive });
          ctx.print(`${name}  Deleted`);
        }
      },
    },

    type: {
      usage: 'type <file> [...]',
      summary: 'Show the contents of files',
      run(ctx, args) {
        for (const name of expect(args, 1)) {
          const path = resolvePath(name, ctx.cwd);
          // A binary file would only fill the window with noise; hex shows its bytes.
          if (ctx.fs.stat(path).binary) throw new ShellError(`${name}: Object is not a text file; try hex ${quote(name)}`);
          ctx.print(ctx.fs.readFile(path).replace(/\n$/, ''));
        }
      },
    },

    echo: {
      usage: 'echo [text]',
      summary: 'Print text; with >file, write it to a file',
      run(ctx, args) {
        ctx.print(args.map((a) => a.text).join(' '));
      },
    },

    copy: {
      usage: 'copy <from> [to] <to> [all]',
      summary: 'Copy a file, or a directory with "all"',
      run(ctx, args) {
        const flags = takeFlags(args);
        const recursive = takeKeyword(args, 'all') || flags.includes('r');
        takeKeyword(args, 'to');
        const [from, to] = expect(args, 2, 2) as [string, string];
        ctx.fs.copy(resolvePath(from, ctx.cwd), resolvePath(to, ctx.cwd), { recursive });
      },
    },

    rename: {
      usage: 'rename <from> [to] <to>',
      summary: 'Rename, or move within one volume',
      run(ctx, args) {
        takeKeyword(args, 'to', 'as');
        const [fromArg, toArg] = expect(args, 2, 2) as [string, string];
        const from = resolvePath(fromArg, ctx.cwd);
        let to = resolvePath(toArg, ctx.cwd);
        if (isInside(ctx.cwd, from)) throw new FsError('in-use', fromArg);
        // Onto an existing directory means "move into it", unless only the case of the name changes.
        if (ctx.fs.exists(to) && ctx.fs.stat(to).type === 'dir' && ctx.fs.realPath(to) !== ctx.fs.realPath(from)) {
          to = resolvePath(ctx.fs.stat(from).name, to);
        }
        ctx.fs.rename(from, to);
      },
    },

    protect: {
      usage: 'protect <name> <bits>',
      summary: 'Set protection bits, e.g. "rwed" or "r"',
      run(ctx, args) {
        const [name, bits] = expect(args, 2, 2) as [string, string];
        const wanted = bits.toLowerCase().replaceAll('-', '');
        if ([...wanted].some((c) => !PROTECTION_BITS.includes(c))) {
          throw new ShellError(`${bits}: Invalid protection bits`);
        }
        const protection = [...PROTECTION_BITS].map((c) => (wanted.includes(c) ? c : '-')).join('');
        ctx.fs.setProtection(resolvePath(name, ctx.cwd), protection);
      },
    },

    info: {
      usage: 'info',
      summary: 'Show the mounted disks and their free space (a record for each)',
      run(ctx, args) {
        expect(args, 0, 0);
        for (const v of ctx.fs.volumes()) {
          ctx.emit({ name: v.name, capacity: v.capacity, used: v.used, free: v.free, full: Math.round((v.used / v.capacity) * 100) });
        }
        ctx.setView((values) => [
          'Mounted disks:',
          'Unit         Size    Used    Free Full',
          ...values.map((v) => {
            const cells = ['capacity', 'used', 'free'].map((key) => formatSize(numberField(v, key)).padStart(7));
            return `${`${field(v, 'name')}:`.padEnd(9)} ${cells.join(' ')} ${String(numberField(v, 'full')).padStart(3)}%`;
          }),
        ]);
      },
    },

    date: {
      usage: 'date',
      summary: 'Show the day, date and time',
      run(ctx, args) {
        expect(args, 0, 0);
        ctx.print(formatDateWithDay(ctx.now()));
      },
    },

    execute: {
      usage: 'execute <file>',
      summary: 'Run the commands in a script file',
      run(ctx, args) {
        const [name] = expect(args, 1, 1) as [string];
        const path = resolvePath(name, ctx.cwd);
        // The bytes of a program read as text are no commands.
        if (ctx.fs.stat(path).binary) {
          throw new ShellError(`execute: ${name} is not a script${/\.wasm$/i.test(name) ? `. To start a program: run ${name}` : ''}`);
        }
        return ctx.runScript(ctx.fs.readFile(path));
      },
    },

    newshell: {
      usage: 'newshell',
      summary: 'Open another Shell window',
      run(ctx, args) {
        expect(args, 0, 0);
        if (!ctx.host.newShell) throw new ShellError('newshell: No window system');
        ctx.host.newShell();
      },
    },

    endshell: {
      usage: 'endshell',
      summary: 'Close this Shell window',
      run(ctx, args) {
        expect(args, 0, 0);
        if (!ctx.host.exit) throw new ShellError('endshell: No window system');
        ctx.host.exit();
      },
    },

    ed: {
      usage: 'ed <file>',
      summary: 'Edit a text file in a window',
      run(ctx, args) {
        const [name] = expect(args, 1, 1);
        if (!ctx.host.edit) throw new ShellError('ed: No window system');
        const path = resolvePath(name!, ctx.cwd);
        if (ctx.fs.exists(path)) {
          const stat = ctx.fs.stat(path);
          if (stat.type === 'dir') throw new FsError('not-file', name);
          if (stat.binary) throw new FsError('not-text', name);
        }
        ctx.host.edit(path);
      },
    },

    run: {
      usage: 'run <program> [arguments]',
      summary: 'Run a JavaScript or WebAssembly program; Ctrl+C stops it',
      run(ctx, args) {
        const [name, ...rest] = expect(args, 1);
        const path = resolvePath(name!, ctx.cwd);
        // A file that is not text can only be a WebAssembly module; the sandbox finds out.
        const source = ctx.fs.stat(path).binary ? ctx.fs.readBytes(path) : ctx.fs.readFile(path);
        ctx.runProgram(path, source, rest);
      },
    },

    hex: {
      usage: 'hex <file>',
      summary: 'Edit the bytes of any file in a window',
      run(ctx, args) {
        const [name] = expect(args, 1, 1);
        if (!ctx.host.hex) throw new ShellError('hex: No window system');
        const path = resolvePath(name!, ctx.cwd);
        if (ctx.fs.exists(path) && ctx.fs.stat(path).type === 'dir') throw new FsError('not-file', name);
        ctx.host.hex(path);
      },
    },

    compile: {
      usage: 'compile <source> [to <program>]',
      summary: 'Compile an AssemblyScript source file to a WebAssembly program',
      run: (ctx, args) => translate(ctx, args, 'compile', 'ts'),
    },

    assemble: {
      usage: 'assemble <source> [to <program>]',
      summary: 'Assemble a WebAssembly text file (.wat) to a program',
      run: (ctx, args) => translate(ctx, args, 'assemble', 'wat'),
    },

    ai: {
      usage: 'ai',
      summary: 'List the language models and which is installed',
      run(ctx, args) {
        expect(args, 0, 0);
        if (!ctx.host.ai) throw new ShellError('ai: No language model in this system');
        for (const model of ctx.host.ai.list()) {
          ctx.print(`${model.active ? '*' : ' '} ${model.id.padEnd(14)} ${model.size.padStart(7)}  ${model.state.padEnd(16)} ${model.name}, ${model.licence}`);
        }
        ctx.print('Install a model with AI Models... in the Tools menu. * answers.');
      },
    },

    ask: {
      usage: 'ask <question>',
      summary: 'Ask the language model; Ctrl+C stops the answer',
      run(ctx, args) {
        if (args.length === 0) throw new ShellError('Usage: ask <question>');
        const question = args.map((arg) => arg.text).join(' ');
        ctx.ask([
          { role: 'system', content: askSystemPrompt(ctx.fs, ctx.cwd, question) },
          { role: 'user', content: question },
        ]);
      },
    },

    do: {
      usage: 'do <request>',
      summary: 'Have the language model turn plain words into commands and run them',
      run(ctx, args) {
        if (args.length === 0) throw new ShellError('Usage: do <request>');
        ctx.do(args.map((arg) => arg.text).join(' '));
      },
    },

    aishell: {
      usage: 'aishell [on|off|yolo]',
      summary: 'Type plain words instead of commands (yolo: never ask first)',
      run(ctx, args) {
        const [word = ctx.aiMode === 'off' ? 'on' : 'off'] = expect(args, 0, 1);
        const mode = word.toLowerCase();
        if (mode !== 'on' && mode !== 'off' && mode !== 'yolo') throw new ShellError('Usage: aishell [on|off|yolo]');
        if (mode !== 'off' && !ctx.host.do) throw new ShellError('aishell: No language model in this system');
        ctx.aiMode = mode;
        if (mode === 'off') {
          ctx.print('AI Shell off: lines are commands again.');
          return;
        }
        ctx.print('AI Shell on: say what you want done, in plain words. The commands it chooses run as if typed;');
        ctx.print(
          mode === 'yolo'
            ? 'nothing is asked first, not even before deleting. Start a line with ! to run it as it is.'
            : 'it asks before deleting or replacing anything. Start a line with ! to run it as it is.',
        );
        ctx.print('aishell off ends it.');
      },
    },

    beep: {
      usage: 'beep',
      summary: 'Sound the system beep',
      run(ctx, args) {
        expect(args, 0, 0);
        if (!ctx.host.sound) throw new ShellError('beep: No sound system');
        ctx.host.sound.beep();
      },
    },

    play: {
      usage: 'play <notes> | <file> [raw [<rate>]]',
      summary: 'Play a tune (C4 E4:400 -:100 sine 440), or a tune, 8SVX or WAV file',
      run(ctx, args) {
        // "raw" behind a file's name takes its bytes as signed 8-bit values, whatever they are.
        const raw = args[1] !== undefined && !args[1].quoted && args[1].text.toLowerCase() === 'raw';
        const words = expect(args, 1);
        const { sound } = ctx.host;
        if (!sound) throw new ShellError('play: No sound system');
        const recorded = (name: string, raw?: { rate?: number }) => {
          const bytes = ctx.fs.readBytes(resolvePath(name, ctx.cwd));
          const recording = sounding('play', () => decodePcm(bytes, raw));
          sounding('play', () => sound.playSample(recording));
          const form = { '8svx': '8SVX', wav: 'WAV', raw: 'raw' }[recording.format];
          ctx.print(`${name}: ${form}, ${recording.rate} Hz, ${(recordingLength(recording) / 1000).toFixed(1)} seconds`);
        };
        if (raw) {
          if (words.length > 3) throw new ShellError('Too many arguments');
          if (words[2] !== undefined && !/^\d+$/.test(words[2])) throw new ShellError(`${words[2]}: Not a rate`);
          return recorded(words[0]!, { rate: words[2] === undefined ? undefined : Number(words[2]) });
        }
        // One word that names a file is a tune kept on a disk. A note with its length
        // ("A4:500") looks like a path on a disk that is not there; it is a note.
        let text = words.join(' ');
        if (words.length === 1) {
          let file: string | null = null;
          try {
            const path = resolvePath(text, ctx.cwd);
            if (ctx.fs.exists(path) && ctx.fs.stat(path).type === 'file') file = path;
          } catch (e) {
            if (!(e instanceof FsError)) throw e;
          }
          if (file !== null) {
            // A recording, by its first bytes; any other file that is not text is refused.
            if (pcmFormat(ctx.fs.readBytes(file))) return recorded(text);
            if (ctx.fs.stat(file).binary) {
              throw new ShellError(`play: ${text} is not an 8SVX or WAV file. For bare 8-bit values: play ${text} raw [rate]`);
            }
            text = ctx.fs.readFile(file);
          }
        }
        sounding('play', () => sound.play(parseTune(text)));
      },
    },

    sound: {
      usage: 'sound [on|off|stop|<volume>]',
      summary: 'Switch the sound, end all tunes, or set the volume (0 to 100)',
      run(ctx, args) {
        const [word] = expect(args, 0, 1);
        const { sound } = ctx.host;
        if (!sound) throw new ShellError('sound: No sound system');
        const wanted = word?.toLowerCase();
        if (wanted === 'on' || wanted === 'off') sound.setOn(wanted === 'on');
        else if (wanted === 'stop') sound.stop();
        else if (wanted !== undefined && /^\d+$/.test(wanted)) sounding('sound', () => sound.setVolume(Number(wanted)));
        else if (wanted !== undefined) throw new ShellError(`${word}: Must be on, off, stop or a volume from 0 to 100`);
        if (wanted !== 'stop') ctx.print(`Sound is ${sound.on ? 'on' : 'off'}, volume ${sound.volume}`);
      },
    },

    syslog: {
      usage: 'syslog [lines]',
      summary: 'Show the newest lines of the system log (20 if not told; a record for each)',
      run(ctx, args) {
        const [count = '20'] = expect(args, 0, 1);
        if (!/^\d+$/.test(count)) throw new ShellError(`${count}: Not a number`);
        if (!ctx.log) throw new ShellError('syslog: No system log');
        const entries = ctx.log.entries();
        for (const { seq, time, level, source, message } of entries.slice(Math.max(0, entries.length - Number(count)))) {
          ctx.emit({ seq, time, level, source, message });
        }
        ctx.setView((values) =>
          values.map((v) =>
            formatEntry({ seq: numberField(v, 'seq'), time: numberField(v, 'time'), level: field(v, 'level') as LogLevel, source: field(v, 'source'), message: field(v, 'message') }),
          ),
        );
      },
    },

    ps: {
      usage: 'ps [-l]',
      summary: 'List the processes: the Workbench, the Shells and what runs in them (a record for each); -l adds counters',
      run(ctx, args) {
        const long = takeFlags(args).includes('l');
        expect(args, 0, 0);
        const { processes } = ctx.host;
        if (!processes) throw new ShellError('ps: No process table');
        const list = processes.list();
        if (list.length === 0) ctx.note('No processes are running');
        for (const p of list) {
          ctx.emit({
            pid: p.pid,
            shell: p.shell,
            kind: p.kind ?? '',
            state: p.state,
            started: p.started,
            command: p.command,
            calls: p.calls,
            lines: p.lines,
            windows: p.windows,
            channels: p.channels,
          });
        }
        const now = ctx.now();
        ctx.setView((values) => {
          if (values.length === 0) return [];
          const counter = (v: Value, key: string, width: number) => String(numberField(v, key)).padStart(width);
          const extra = (v?: Value) =>
            !long ? '' : v !== undefined ? ` ${counter(v, 'calls', 6)} ${counter(v, 'lines', 6)} ${counter(v, 'windows', 3)} ${counter(v, 'channels', 3)}` : '  CALLS  LINES WIN SND';
          return [
            `  PID SHELL STATE        TIME${extra()} COMMAND`,
            ...values.map((v) => {
              const shell = numberField(v, 'shell');
              const time = formatRunTime(now - numberField(v, 'started'));
              return `${counter(v, 'pid', 5)} ${(shell > 0 ? String(shell) : '-').padStart(5)} ${field(v, 'state').padEnd(8)} ${time.padStart(7)}${extra(v)} ${field(v, 'command')}`;
            }),
          ];
        });
      },
    },

    net: {
      usage: 'net',
      summary: "Show this machine's name, its links and its open ports",
      run(ctx, args) {
        expect(args, 0, 0);
        const { net } = ctx.host;
        if (!net) throw new ShellError('net: No network in this system');
        const links = net.links();
        ctx.print(`Machine: ${net.machine}`);
        ctx.print(`Links:   ${links.length ? links.join(', ') : 'none (only this machine is reachable)'}`);
        ctx.print(`Ports:   ${net.ports().map((port) => PORT_NAMES[port] ? `${port} (${PORT_NAMES[port]})` : String(port)).join(', ')}`);
      },
    },

    ping: {
      usage: 'ping <machine>|* [<count>]',
      summary: 'Send packets to a machine (or every machine) and time the answers',
      run(ctx, args) {
        const [target, count = '4'] = expect(args, 1, 2);
        const n = Number(count);
        if (!/^\d+$/.test(count) || n < 1 || n > 100) throw new ShellError('ping: The count is a number from 1 to 100');
        ctx.ping(target!.toLowerCase(), n);
      },
    },

    talk: {
      usage: 'talk <machine>',
      summary: 'Type lines to another machine and read its answers; Ctrl+C ends',
      run(ctx, args) {
        const [target] = expect(args, 1, 1);
        ctx.talk(target!.toLowerCase());
      },
    },

    kill: {
      usage: 'kill <pid> [...]',
      summary: 'Stop processes, as Ctrl+C in their Shell would',
      run(ctx, args) {
        const pids = expect(args, 1);
        const { processes } = ctx.host;
        if (!processes) throw new ShellError('kill: No process table');
        for (const pid of pids) {
          if (!/^\d+$/.test(pid)) throw new ShellError(`kill: ${pid}: Not a process number`);
          if (!processes.kill(Number(pid))) throw new ShellError(`kill: ${pid}: No such process`);
        }
      },
    },

    cls: {
      usage: 'cls',
      summary: 'Clear the window',
      run(ctx) {
        ctx.clear();
      },
    },

    help: {
      usage: 'help [<topic>|<command>]',
      summary: 'List the commands, or explain a topic or a command',
      run(ctx, args) {
        const [word] = expect(args, 0, 1);
        if (word !== undefined) {
          const lower = word.toLowerCase();
          const topic = findTopic(lower);
          const command = COMMANDS.get(ALIASES.get(lower) ?? lower);
          if (!topic && !command) throw new ShellError(`help: No topic or command ${word}. Topics: ${TOPICS.map((t) => t.name).join(', ')}`);
          if (topic) {
            ctx.print(topic.title);
            for (const row of wrap(topic.text, 78)) ctx.print(row);
          }
          if (command) {
            if (topic) ctx.print('');
            ctx.print(`${command.usage} - ${command.summary}`);
          }
          return;
        }
        for (const command of COMMANDS.values()) {
          ctx.print(`${command.usage.padEnd(28)} ${command.summary}`);
        }
        ctx.print(`Also: ${[...ALIASES].map(([alias, name]) => `${alias}=${name}`).join(' ')}`);
        ctx.print('Join commands with | to hand the values of one to the next: list | where { size > 1000 } | sort -r size');
        ctx.print(`Topics, for help <topic>: ${TOPICS.map((topic) => topic.name).join(', ')}`);
      },
    },
  } satisfies Record<string, Command>),
);

/** About how many characters the system prompt of `ask` may take (the model's context is small). */
export const ASK_BUDGET = 4500;

/** Every command, for the guide. */
export function guideCommands() {
  return [...COMMANDS].map(([name, command]) => ({ name, usage: command.usage, summary: command.summary }));
}

/**
 * What the language model is told before a question from the Shell: what the system is,
 * where the Shell stands, the programs on the disks, the commands (those the question names
 * with their usage) and the topics of the guide that fit the question.
 */
export function askSystemPrompt(fs: FileSystem, cwd: string, question: string): string {
  return guidePrompt({
    role:
      'You are the helper in the Shell of Browser OS. Answer briefly, in a few short sentences, from what is written here; do not invent commands. ' +
      'When asked how to do something, give the Shell command line.',
    question,
    budget: ASK_BUDGET,
    facts: machineFacts(fs, cwd),
    commands: guideCommands(),
  });
}

/** About how many characters the system prompt of the Chat window may take, leaving room for the conversation. */
export const CHAT_BUDGET = 3500;

/** What the language model is told before a question in the Chat window. */
export function chatSystemPrompt(fs: FileSystem, question: string): string {
  return guidePrompt({
    role:
      'You are a friendly helper inside Browser OS. Answer briefly. When the question is about Browser OS, answer from what is written here and do not invent commands or menus.',
    question,
    budget: CHAT_BUDGET,
    facts: machineFacts(fs),
    commands: guideCommands(),
  });
}

/** Text cut into rows of at most `width` characters, at blanks. */
function wrap(text: string, width: number): string[] {
  const rows: string[] = [];
  let row = '';
  for (const word of text.split(' ')) {
    if (row && row.length + 1 + word.length > width) {
      rows.push(row);
      row = word;
    } else {
      row = row ? `${row} ${word}` : word;
    }
  }
  if (row) rows.push(row);
  return rows;
}

/** Unix names for people whose fingers know them. */
export const ALIASES = new Map<string, string>([
  ['ls', 'dir'],
  ['pwd', 'cd'],
  ['mkdir', 'makedir'],
  ['rm', 'delete'],
  ['cat', 'type'],
  ['cp', 'copy'],
  ['mv', 'rename'],
  ['clear', 'cls'],
  ['exit', 'endshell'],
  ['edit', 'ed'],
  ['asc', 'compile'],
  ['wat2wasm', 'assemble'],
  ['status', 'ps'],
  ['break', 'kill'],
]);
