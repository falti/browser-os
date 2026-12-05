import { FsError, resolvePath, type FileSystem } from '../fs';
import { ALIASES, COMMANDS, ShellError, type CommandContext, type ShellHost } from './commands';
import type { SysLog } from '../syslog';
import { quote, tokenize, type Token } from './tokenize';

/**
 * Whether the Shell takes plain language: off, on (each line is a request for `do`, and
 * lines that destroy something are agreed to first), or yolo (the same without asking).
 */
export type AiMode = 'off' | 'on' | 'yolo';

export interface ShellResult {
  /** Text to show; lines are separated by newlines, with none at the end. */
  output: string;
  ok: boolean;
  /** True when the window should clear its scrollback before showing `output`. */
  clear: boolean;
}

export interface ShellOptions {
  /** Absolute start directory. Defaults to the root of the first volume. */
  cwd?: string;
  /** The number shown in the prompt. */
  process?: number;
  /** What the window around this Shell can do for it (newshell, endshell). */
  host?: ShellHost;
  /** The system clock, in milliseconds since 1970. Defaults to the real one. */
  now?: () => number;
  /** The system log: every command line is reported there, and `syslog` prints from it. */
  log?: SysLog;
}

const MAX_SCRIPT_DEPTH = 8;

/** Where the output of script lines goes. */
interface Sink {
  print(text: string): void;
  clear(): void;
}

/** A script that waits for a program: its lines, and the one it goes on with. */
interface Suspended {
  lines: string[];
  /** Index of the next line to run; as a number from 1 it is the line that started the program. */
  next: number;
  depth: number;
  /** Lines handed to resume() rather than read from a file: each is shown as typed, and a failure ends them without a line number. */
  echo?: boolean;
}

interface Redirect {
  path: string;
  append: boolean;
}

/**
 * One command-line session: a current directory plus `run()`.
 * It has no DOM and no history; a window feeds it lines and shows what comes back.
 */
export class Shell {
  cwd: string;
  /** In AI mode a line typed is a request in plain words; one that starts with "!" runs as it is. */
  aiMode: AiMode = 'off';
  /** The command line being carried out just now (the innermost, in a script), or null. */
  current: string | null = null;
  private readonly process: number;
  private readonly host: ShellHost;
  private readonly now: () => number;
  private readonly log: SysLog | undefined;
  /** True from the start of a program by `run` until resume() says it has ended. */
  private waiting = false;
  /** The scripts that wait for that program, innermost first. */
  private suspended: Suspended[] = [];

  constructor(
    readonly fs: FileSystem,
    options: ShellOptions = {},
  ) {
    this.cwd = fs.realPath(options.cwd ?? `${fs.volumes()[0]?.name ?? ''}:`);
    this.process = options.process ?? 1;
    this.host = options.host ?? {};
    this.now = options.now ?? Date.now;
    this.log = options.log;
  }

  get prompt(): string {
    return `${this.aiMode === 'off' ? '' : 'AI '}${this.process}.${this.cwd}> `;
  }

  run(line: string): ShellResult {
    if (this.aiMode !== 'off') {
      const text = line.trim();
      // "!" runs a line as it is; aishell stays reachable, or there would be no way back.
      if (text.startsWith('!')) return this.runAt(text.slice(1), 0);
      if (text !== '' && !/^aishell(\s|$)/i.test(text)) return this.runAt(`do ${quote(text)}`, 0);
    }
    return this.runAt(line, 0);
  }

  /**
   * Runs a line as a command, also in AI mode: for lines that were chosen already, such as
   * those `do` got from the model, or that a program hands to system().
   */
  runCommand(line: string): ShellResult {
    return this.runAt(line, 0);
  }

  /** True while a program started by `run` is running; resume() ends that. */
  get busy(): boolean {
    return this.waiting;
  }

  /**
   * To be called when the program started by `run` has ended. Scripts that waited for it go
   * on with their next lines, and the result is what those print; a script may start another
   * program and wait again. With `failed` (the program ended with an error or was stopped)
   * the scripts stop there instead, as after any failing line.
   *
   * `then` are command lines to run first, before any script goes on, each shown as typed
   * (`do` hands over this way the lines from the first that starts a program). They may start
   * a program themselves and wait again; a failing one stops the scripts behind it too.
   */
  resume(failed = false, then: string[] = []): ShellResult {
    const frames = this.suspended;
    if (!failed && then.length > 0) frames.unshift({ lines: then, next: 0, depth: 0, echo: true });
    this.suspended = [];
    this.waiting = false;
    const lines: string[] = [];
    let clear = false;
    const sink: Sink = {
      print: (text) => lines.push(text),
      clear: () => {
        lines.length = 0;
        clear = true;
      },
    };
    let ok = !failed;
    for (const [i, frame] of frames.entries()) {
      if (!ok) {
        sink.print(`Script stopped at line ${frame.next}`);
        continue;
      }
      ok = this.runLines(frame.lines, frame.next, frame.depth, sink, frame.echo);
      if (this.waiting) {
        // Waiting again: the scripts further out wait behind what was just suspended.
        this.suspended.push(...frames.slice(i + 1));
        break;
      }
    }
    return { output: lines.join('\n'), ok, clear };
  }

  /**
   * Runs the lines of a script from `start` on and stops at the first that fails. A line
   * that starts a program suspends the script: the rest is kept for resume().
   */
  private runLines(lines: string[], start: number, depth: number, out: Sink, echo = false): boolean {
    for (let i = start; i < lines.length; i++) {
      const waited = this.waiting;
      if (echo) out.print(`${this.prompt}${lines[i]!}`);
      const result = this.runAt(lines[i]!, depth);
      if (result.clear) out.clear();
      if (result.output) out.print(result.output);
      if (!result.ok) {
        if (!echo) out.print(`Script stopped at line ${i + 1}`);
        return false;
      }
      if (this.waiting && !waited) {
        this.suspended.push({ lines, next: i + 1, depth, echo });
        return true;
      }
    }
    return true;
  }

  /** Has the host start something that runs on, and marks the Shell as waiting for its end. */
  private wait(command: string, start: () => void): void {
    if (this.waiting) throw new ShellError(`${command}: A program is already running in this Shell`);
    // Set first: it may be over before the host returns.
    this.waiting = true;
    try {
      start();
    } catch (e) {
      this.waiting = false;
      throw e;
    }
  }

  /** For a line that names a program as if it were a command: how a program is started. */
  private programHint(name: string): string {
    try {
      if (/.\.(js|wasm)$/i.test(name) && this.fs.stat(resolvePath(name, this.cwd)).type === 'file') {
        return `. To start a program: run ${name}`;
      }
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
    }
    return '';
  }

  /** `depth` counts the scripts this line is nested in. */
  private runAt(line: string, depth: number): ShellResult {
    const lines: string[] = [];
    let clear = false;
    const done = (ok: boolean): ShellResult => ({ output: lines.join('\n'), ok, clear });

    try {
      const args = tokenize(line);
      const redirect = takeRedirect(args);
      const first = args.shift();
      if (!first) return done(true);
      this.log?.info('shell', `${this.process}${depth > 0 ? ' script' : ''}> ${line.trim()}`);

      const name = first.text.toLowerCase();
      const command = COMMANDS.get(ALIASES.get(name) ?? name);
      if (!command) throw new ShellError(`${first.text}: Unknown command${this.programHint(first.text)}`);

      const shell = this;
      const ctx: CommandContext = {
        fs: this.fs,
        host: this.host,
        now: this.now,
        log: this.log,
        get cwd() {
          return shell.cwd;
        },
        set cwd(path) {
          shell.cwd = path;
        },
        get aiMode() {
          return shell.aiMode;
        },
        set aiMode(mode) {
          shell.aiMode = mode;
        },
        print: (text) => lines.push(text),
        clear: () => {
          lines.length = 0;
          clear = true;
        },
        runScript: (text) => {
          if (depth >= MAX_SCRIPT_DEPTH) throw new ShellError('Too many nested scripts');
          return this.runLines(text.split('\n'), 0, depth + 1, ctx);
        },
        runProgram: (path, source, programArgs) => {
          const { runProgram } = this.host;
          if (!runProgram) throw new ShellError('run: No window system');
          this.wait('run', () => runProgram(path, source, programArgs));
        },
        compile: (source, output) => {
          const { compile } = this.host;
          if (!compile) throw new ShellError('compile: No window system');
          this.wait('compile', () => compile(source, output));
        },
        do: (request) => {
          const { do: carry } = this.host;
          if (!carry) throw new ShellError('do: No language model in this system');
          this.wait('do', () => carry(request, { confirm: this.aiMode !== 'yolo' }));
        },
        ask: (messages) => {
          const { ask } = this.host;
          if (!ask) throw new ShellError('ask: No language model in this system');
          this.wait('ask', () => ask(messages));
        },
        ping: (target, count) => {
          const { ping } = this.host;
          if (!ping) throw new ShellError('ping: No network in this system');
          this.wait('ping', () => ping(target, count));
        },
        talk: (target) => {
          const { talk } = this.host;
          if (!talk) throw new ShellError('talk: No network in this system');
          this.wait('talk', () => talk(target));
        },
      };
      const outer = this.current;
      this.current = line.trim();
      let ok: boolean;
      try {
        ok = command.run(ctx, args) !== false;
      } finally {
        this.current = outer;
      }

      if (ok && redirect) {
        const text = lines.length ? lines.join('\n') + '\n' : '';
        lines.length = 0; // even if the write fails, the text was not meant for the window
        this.fs.writeFile(resolvePath(redirect.path, this.cwd), text, { append: redirect.append });
      }
      if (!ok) this.log?.warn('shell', `${this.process}> failed: ${line.trim()}`);
      return done(ok);
    } catch (e) {
      if (!(e instanceof FsError || e instanceof ShellError)) throw e;
      lines.push(e.message);
      this.log?.warn('shell', `${this.process}> failed: ${e.message}`);
      return done(false);
    }
  }
}

/** Removes ">file", ">>file", "> file" or ">> file" from the arguments. The last one wins. */
function takeRedirect(args: Token[]): Redirect | undefined {
  let redirect: Redirect | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.quoted || !arg.text.startsWith('>')) continue;
    const append = arg.text.startsWith('>>');
    let path = arg.text.slice(append ? 2 : 1);
    let count = 1;
    if (path === '') {
      const next = args[i + 1];
      if (!next) throw new ShellError('Required argument missing');
      path = next.text;
      count = 2;
    }
    redirect = { path, append };
    args.splice(i, count);
    i--;
  }
  return redirect;
}
