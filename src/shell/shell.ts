import { FsError, resolvePath, type FileSystem } from '../fs';
import { ALIASES, COMMANDS, ShellError, type CommandContext, type ShellHost } from './commands';
import type { SysLog } from '../syslog';
import { tokenize, type Token } from './tokenize';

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
  private readonly process: number;
  private readonly host: ShellHost;
  private readonly now: () => number;
  private readonly log: SysLog | undefined;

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
    return `${this.process}.${this.cwd}> `;
  }

  run(line: string): ShellResult {
    return this.runAt(line, 0);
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
      if (!command) throw new ShellError(`${first.text}: Unknown command`);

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
        print: (text) => lines.push(text),
        clear: () => {
          lines.length = 0;
          clear = true;
        },
        runScript: (text) => {
          if (depth >= MAX_SCRIPT_DEPTH) throw new ShellError('Too many nested scripts');
          for (const [i, scriptLine] of text.split('\n').entries()) {
            const result = this.runAt(scriptLine, depth + 1);
            if (result.clear) ctx.clear();
            if (result.output) lines.push(result.output);
            if (!result.ok) {
              lines.push(`Script stopped at line ${i + 1}`);
              return false;
            }
          }
          return true;
        },
      };
      const ok = command.run(ctx, args) !== false;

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
