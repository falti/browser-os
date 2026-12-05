import { FsError, isInside, resolvePath, type FileSystem } from '../fs';
import { decodePcm, pcmFormat, recordingLength } from '../sound/pcm';
import { parseTune, SoundError, type Note, type Sample } from '../sound/tune';
import { formatEntry, type SysLog } from '../syslog';
import { formatDate, formatDateWithDay, formatRunTime } from './date';
import type { AiMode } from './shell';
import { quote, type Token } from './tokenize';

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
   * resume().
   */
  runProgram?(path: string, source: string | Uint8Array, args: string[]): void;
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
  /** Adds one line (or several, separated by newlines) to the output. */
  print(text: string): void;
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
   * returns at once. A script that does this waits there until the program has ended.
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

export const COMMANDS = new Map<string, Command>(
  Object.entries({
    dir: {
      usage: 'dir [path]',
      summary: 'Show the names in a directory',
      run(ctx, args) {
        const [target = ''] = expect(args, 0, 1);
        const path = resolvePath(target, ctx.cwd);
        const stat = ctx.fs.stat(path);
        const entries = stat.type === 'dir' ? ctx.fs.readDir(path) : [stat];
        for (const e of entries) if (e.type === 'dir') ctx.print(`     ${e.name} (dir)`);
        const files = entries.filter((e) => e.type === 'file').map((e) => e.name);
        for (let i = 0; i < files.length; i += 2) {
          ctx.print(`  ${files[i]!.padEnd(32)} ${files[i + 1] ?? ''}`.trimEnd());
        }
      },
    },

    list: {
      usage: 'list [path]',
      summary: 'Show names with size, protection and date',
      run(ctx, args) {
        const [target = ''] = expect(args, 0, 1);
        const path = resolvePath(target, ctx.cwd);
        const stat = ctx.fs.stat(path);
        const entries = stat.type === 'dir' ? ctx.fs.readDir(path) : [stat];
        if (entries.length === 0) {
          ctx.print(`Directory "${ctx.fs.realPath(path)}" is empty`);
          return;
        }
        let files = 0;
        let bytes = 0;
        for (const e of entries) {
          const size = e.type === 'dir' ? 'Dir' : String(e.size);
          ctx.print(`${e.name.padEnd(24)} ${size.padStart(8)} ${e.protection} ${formatDate(e.modified)}`);
          if (e.type === 'file') {
            files++;
            bytes += e.size;
          }
        }
        const dirs = entries.length - files;
        ctx.print(
          `${plural(files, 'file', 'files')} - ${plural(dirs, 'directory', 'directories')} - ${plural(bytes, 'byte', 'bytes')}`,
        );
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
      summary: 'Show the mounted disks and their free space',
      run(ctx, args) {
        expect(args, 0, 0);
        ctx.print('Mounted disks:');
        ctx.print('Unit         Size    Used    Free Full');
        for (const v of ctx.fs.volumes()) {
          const full = Math.round((v.used / v.capacity) * 100);
          const cells = [v.capacity, v.used, v.free].map((n) => formatSize(n).padStart(7));
          ctx.print(`${(v.name + ':').padEnd(9)} ${cells.join(' ')} ${String(full).padStart(3)}%`);
        }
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
        ctx.ask([
          { role: 'system', content: askSystemPrompt(ctx.cwd) },
          { role: 'user', content: args.map((arg) => arg.text).join(' ') },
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
      summary: 'Show the newest lines of the system log (20 if not told)',
      run(ctx, args) {
        const [count = '20'] = expect(args, 0, 1);
        if (!/^\d+$/.test(count)) throw new ShellError(`${count}: Not a number`);
        if (!ctx.log) throw new ShellError('syslog: No system log');
        const entries = ctx.log.entries();
        for (const entry of entries.slice(Math.max(0, entries.length - Number(count)))) ctx.print(formatEntry(entry));
      },
    },

    ps: {
      usage: 'ps [-l]',
      summary: 'List the processes: the Workbench, the Shells and what runs in them; -l adds counters',
      run(ctx, args) {
        const long = takeFlags(args).includes('l');
        expect(args, 0, 0);
        const { processes } = ctx.host;
        if (!processes) throw new ShellError('ps: No process table');
        const list = processes.list();
        if (list.length === 0) {
          ctx.print('No processes are running');
          return;
        }
        const extra = (p?: ShellProcess) =>
          !long ? '' : p ? ` ${String(p.calls).padStart(6)} ${String(p.lines).padStart(6)} ${String(p.windows).padStart(3)} ${String(p.channels).padStart(3)}` : '  CALLS  LINES WIN SND';
        ctx.print(`  PID SHELL STATE        TIME${extra()} COMMAND`);
        for (const p of list) {
          const time = formatRunTime(ctx.now() - p.started);
          ctx.print(`${String(p.pid).padStart(5)} ${(p.shell > 0 ? String(p.shell) : '-').padStart(5)} ${p.state.padEnd(8)} ${time.padStart(7)}${extra(p)} ${p.command}`);
        }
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
      usage: 'help',
      summary: 'Show this list',
      run(ctx) {
        for (const command of COMMANDS.values()) {
          ctx.print(`${command.usage.padEnd(28)} ${command.summary}`);
        }
        ctx.print(`Also: ${[...ALIASES].map(([alias, name]) => `${alias}=${name}`).join(' ')}`);
      },
    },
  } satisfies Record<string, Command>),
);

/**
 * What the language model is told before a question from the Shell: where it is, and the
 * commands it may suggest, so that a small model can help with a command line.
 */
export function askSystemPrompt(cwd: string): string {
  const commands = [...COMMANDS.values()].map((command) => `${command.usage} - ${command.summary}`).join('\n');
  return [
    'You are the helper in the Shell of Browser OS, an operating system in the style of the Amiga Workbench that runs in a web browser.',
    `Paths look like Work:Projects/Notes.txt; disks are System:, Work: and RAM:. The current directory is ${cwd}.`,
    'Answer briefly, in a few short sentences. When asked how to do something, give the Shell command line.',
    `The Shell commands are:\n${commands}`,
  ].join('\n');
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
