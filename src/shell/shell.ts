import { FsError, resolvePath, type FileSystem } from '../fs';
import { ALIASES, COMMANDS, ShellError, type Command, type CommandContext, type ShellHost } from './commands';
import type { SysLog } from '../syslog';
import { Evaluator, ExprError, GLOBAL_NAMES, parseExpression, Scope, toValue } from './expr';
import { Interpreter, isCode, parseScript, ScriptError, type ParseContext, type Pause, type Stmt } from './script';
import { quote, tokenize, type Token } from './tokenize';
import { formatValues, type Value, type View } from './value';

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

/** How deep `$( )` may go inside `$( )`. */
const MAX_SUBSTITUTION_DEPTH = 8;

/** Where the output of script lines goes. */
interface Sink {
  print(text: string): void;
  clear(): void;
}

/** Lines that wait for a program (those `do` handed back): the lines, and the one it goes on with. */
interface WaitingLines {
  kind: 'lines';
  lines: string[];
  /** Index of the next line to run; as a number from 1 it is the line that started the program. */
  next: number;
  depth: number;
  /** Each line is shown as typed, and a failure ends them without a line number. */
  echo?: boolean;
}

/** A script that waits for a program: the interpreter, paused where it started it. */
interface WaitingScript {
  kind: 'script';
  run: Generator<Pause, boolean, boolean>;
  interpreter: Interpreter;
}

/** A command line whose program runs: the commands after it get what it writes. */
interface WaitingPipeline {
  kind: 'pipeline';
  running: RunningLine;
  /** The stage after the program. */
  next: number;
}

/** A command line under way, its commands looked up. */
interface RunningLine {
  line: string;
  depth: number;
  scope: Scope;
  commands: { command: Command; args: Token[] }[];
  redirect: Redirect | undefined;
  outcome: Outcome;
}

type Suspended = WaitingLines | WaitingScript | WaitingPipeline;

interface Redirect {
  path: string;
  append: boolean;
}

/** What one command line did, before it is shown. */
interface Outcome {
  /** Messages for the window (ctx.note), in the order they came. */
  shown: string[];
  values: Value[];
  view: View | undefined;
  clear: boolean;
  ok: boolean;
  /** The message of a failure that was thrown. */
  error?: string;
}

/** A value as one argument of a command. */
function argumentText(value: Value): string {
  if (typeof value === 'string') return value;
  if (value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * One command-line session: a current directory, variables, plus `run()`.
 * It has no DOM and no history; a window feeds it lines and shows what comes back.
 */
export class Shell {
  cwd: string;
  /** In AI mode a line typed is a request in plain words; one that starts with "!" runs as it is. */
  aiMode: AiMode = 'off';
  /** The command line being carried out just now (the innermost, in a script), or null. */
  current: string | null = null;
  /** The variables of lines typed into this Shell; scripts see them, and declare their own. */
  readonly variables = new Scope();
  private readonly process: number;
  private readonly host: ShellHost;
  private readonly now: () => number;
  private readonly log: SysLog | undefined;
  /** True from the start of a program by `run` until resume() says it has ended. */
  private waiting = false;
  /** The scripts that wait for that program, innermost first. */
  private suspended: Suspended[] = [];
  /** Where a program may not be waited for just now ("inside $( )"), or null. */
  private noWait: string | null = null;
  /** True while the interpreter carries out a command: `execute` hands its script over instead of running it. */
  private interpreting = false;
  /** The script `execute` handed over, for the interpreter to run in its place. */
  private nested: { body: Stmt[]; depth: number } | null = null;
  private substitutions = 0;
  /**
   * Where scripts print just now: the output of the line being run or resumed. A function
   * declared by an earlier line prints here too, wherever it is called from.
   */
  private sink: Sink | null = null;
  private readonly parseContext: ParseContext = {
    isCommand: (name) => {
      const lower = name.toLowerCase();
      return COMMANDS.has(ALIASES.get(lower) ?? lower);
    },
    isGlobal: (name) => GLOBAL_NAMES.has(name),
    isDeclared: (name) => this.variables.has(name),
  };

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

  /** Runs a typed line: a command line, or code (see script.ts). */
  run(line: string): ShellResult {
    if (this.aiMode !== 'off') {
      const text = line.trim();
      // "!" runs a line as it is; aishell stays reachable, or there would be no way back.
      if (text.startsWith('!')) return this.runTyped(text.slice(1));
      if (text !== '' && !/^aishell(\s|$)/i.test(text)) return this.runAt(`do ${quote(text)}`, 0);
    }
    return this.runTyped(line);
  }

  /**
   * Runs a line as a command, also in AI mode: for lines that were chosen already, such as
   * those `do` got from the model, or that a program hands to system().
   */
  runCommand(line: string): ShellResult {
    return this.collecting(() => this.runAt(line, 0));
  }

  /**
   * Runs a command line with what functions in it print (`each { greet(name) }`) shown
   * before its own output.
   */
  private collecting(action: () => ShellResult): ShellResult {
    const printed: string[] = [];
    let clear = false;
    const result = this.printingTo(
      {
        print: (text) => printed.push(text),
        clear: () => {
          printed.length = 0;
          clear = true;
        },
      },
      action,
    );
    if (printed.length === 0 && !clear) return result;
    return { ...result, output: [...printed, ...(result.output ? [result.output] : [])].join('\n'), clear: result.clear || clear };
  }

  /** True while a program started by `run` is running; resume() ends that. */
  get busy(): boolean {
    return this.waiting;
  }

  /**
   * To be called when the program started by `run` has ended. Scripts that waited for it go
   * on, and the result is what they print; a script may start another program and wait
   * again. With `failed` (the program ended with an error or was stopped) the scripts stop
   * there instead, as after any failing line.
   *
   * `then` are command lines to run first, before any script goes on, each shown as typed
   * (`do` hands over this way the lines from the first that starts a program). They may start
   * a program themselves and wait again; a failing one stops the scripts behind it too.
   */
  resume(failed = false, then: string[] = []): ShellResult {
    const frames = this.suspended;
    if (!failed && then.length > 0) frames.unshift({ kind: 'lines', lines: then, next: 0, depth: 0, echo: true });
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
    this.printingTo(sink, () => {
      for (const [i, frame] of frames.entries()) {
        if (frame.kind === 'script') {
          // The script hears whether what it waited for failed; then it stops there itself.
          ok = this.drive(frame, !ok, sink);
        } else if (frame.kind === 'pipeline') {
          // The rest of the line, on what the program wrote; a program that failed ends it.
          if (!ok) continue;
          const outcome = this.carryOn(frame.running, frame.next);
          if (outcome.clear) sink.clear();
          const shown = shownLines(outcome);
          if (shown.length > 0) sink.print(shown.join('\n'));
          ok = outcome.ok;
        } else if (!ok) {
          sink.print(`Script stopped at line ${frame.next}`);
          continue;
        } else {
          ok = this.runLines(frame.lines, frame.next, frame.depth, sink, frame.echo);
        }
        if (this.waiting) {
          // Waiting again: the scripts further out wait behind what was just suspended.
          this.suspended.push(...frames.slice(i + 1));
          break;
        }
      }
    });
    return { output: lines.join('\n'), ok, clear };
  }

  /** A typed line: code goes to the interpreter, anything else is a command line. */
  private runTyped(line: string): ShellResult {
    if (!isCode(line, this.parseContext)) return this.collecting(() => this.runAt(line, 0));
    const lines: string[] = [];
    let clear = false;
    const sink: Sink = {
      print: (text) => lines.push(text),
      clear: () => {
        lines.length = 0;
        clear = true;
      },
    };
    this.log?.info('shell', `${this.process}> ${line.trim()}`);
    const outer = this.current;
    this.current = line.trim();
    let ok: boolean;
    try {
      ok = this.startScript(line, this.variables, 0, sink, false);
    } finally {
      this.current = outer;
    }
    if (!ok) this.log?.warn('shell', `${this.process}> failed: ${line.trim()}`);
    return { output: lines.join('\n'), ok, clear };
  }

  /**
   * Runs a script (`file`: from `execute`, which says at which line it stopped) until it ends
   * or waits for a program; then it is kept for resume(). False when it failed.
   */
  private startScript(source: string, scope: Scope, depth: number, sink: Sink, file: boolean): boolean {
    let body: Stmt[];
    try {
      body = parseScript(source, this.parseContext);
    } catch (e) {
      if (!(e instanceof ScriptError)) throw e;
      sink.print(file ? e.message : `${e.message} (character ${e.column})`);
      if (file) sink.print(`Script stopped at line ${e.line}`);
      return false;
    }
    const interpreter = this.interpreter();
    return this.drive({ kind: 'script', run: interpreter.run(body, scope, depth, file), interpreter }, false, sink);
  }

  /** Drives a script on, telling it whether what it waited for failed; keeps it if it waits again. */
  private drive(frame: WaitingScript, failed: boolean, sink: Sink): boolean {
    frame.interpreter.awake();
    const step = this.printingTo(sink, () => frame.run.next(failed));
    if (step.done) return step.value;
    this.suspended.push(frame);
    return true;
  }

  /** Runs `action` with what scripts print going to `sink`. */
  private printingTo<T>(sink: Sink, action: () => T): T {
    const outer = this.sink;
    this.sink = sink;
    try {
      return action();
    } finally {
      this.sink = outer;
    }
  }

  /** What a script prints, where it goes just now; dropped when nothing is being run. */
  private readonly out: Sink = {
    print: (text) => this.sink?.print(text),
    clear: () => this.sink?.clear(),
  };

  private interpreter(): Interpreter {
    const out = { sink: this.out };
    const evaluator = new Evaluator({
      now: this.now,
      command: (line, scope) => this.valuesOf(line, scope, 0),
      print: (text) => out.sink.print(text),
    });
    return new Interpreter(evaluator, {
      command: (text, scope, depth, canWait) => {
        const waited = this.waiting;
        const noWait = this.noWait;
        const interpreting = this.interpreting;
        if (!canWait) this.noWait = 'inside a function';
        this.interpreting = true;
        let result: ShellResult;
        try {
          result = this.runAt(text, depth, scope);
        } finally {
          this.noWait = noWait;
          this.interpreting = interpreting;
        }
        if (result.clear) out.sink.clear();
        if (result.output) out.sink.print(result.output);
        return { ok: result.ok, waits: this.waiting && !waited };
      },
      takeNested: () => {
        const nested = this.nested;
        this.nested = null;
        return nested;
      },
      print: (text) => out.sink.print(text),
      show: (value) => {
        const lines = formatValues(Array.isArray(value) ? value : [value]);
        if (lines.length > 0) out.sink.print(lines.join('\n'));
      },
    });
  }

  /** `$( line )`: the values the line hands on. It may not wait for a program. */
  private valuesOf(line: string, scope: Scope, depth: number): Value[] {
    if (this.substitutions >= MAX_SUBSTITUTION_DEPTH) throw new ExprError('Too many $( ) inside one another');
    const noWait = this.noWait;
    const interpreting = this.interpreting;
    this.noWait = 'inside $( )';
    this.interpreting = false;
    this.substitutions++;
    let outcome: Outcome;
    try {
      outcome = this.pipeline(line, depth, scope);
    } finally {
      this.noWait = noWait;
      this.interpreting = interpreting;
      this.substitutions--;
    }
    if (!outcome.ok) {
      const said = outcome.error ?? [...outcome.shown, ...(outcome.view ? outcome.view(outcome.values) : formatValues(outcome.values))].join('\n');
      throw new ExprError(said || `$(${line.trim()}) failed`);
    }
    return outcome.values;
  }

  /**
   * Runs command lines from `start` on and stops at the first that fails. A line that starts
   * a program suspends them: the rest is kept for resume().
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
        this.suspended.push({ kind: 'lines', lines, next: i + 1, depth, echo });
        return true;
      }
    }
    return true;
  }

  /** Has the host start something that runs on, and marks the Shell as waiting for its end. */
  private wait(command: string, start: () => void): void {
    if (this.noWait) throw new ShellError(`${command}: Cannot be used ${this.noWait}`);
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

  /** One command line, shown: what its last command gives, through its view. */
  private runAt(line: string, depth: number, scope: Scope = this.variables): ShellResult {
    const outcome = this.pipeline(line, depth, scope);
    return { output: shownLines(outcome).join('\n'), ok: outcome.ok, clear: outcome.clear };
  }

  /**
   * The arguments as the command gets them: `$name`, `$name.field` and `${ expression }` are
   * the value of the expression, `$( line )` the values of a command line; alone in a word an
   * array gives an argument for each item, with text around it the word is one argument.
   * What comes in this way is never a keyword, flag or redirection.
   */
  private expand(tokens: Token[], scope: Scope, depth: number): Token[] {
    const out: Token[] = [];
    const add = (value: Value) => {
      for (const item of Array.isArray(value) ? value : [value]) out.push({ text: argumentText(item), quoted: true });
    };
    for (const token of tokens) {
      try {
        if (token.parts) {
          const unclosed = token.parts.find((part) => part.unclosed);
          if (unclosed) throw new ExprError(`Missing "${unclosed.kind === 'command' ? ')' : '}'}"`);
          const values = token.parts.map((part): Value =>
            part.kind === 'text' ? part.text : part.kind === 'command' ? this.valuesOf(part.text, scope, depth) : this.evaluateArgument(part.text, scope, depth),
          );
          // Alone it may be several arguments; with text around it, it is part of one.
          if (values.length === 1) add(values[0]!);
          else out.push({ text: values.map((v) => (Array.isArray(v) ? v.map(argumentText).join(' ') : argumentText(v))).join(''), quoted: true });
        } else if (!token.quoted && !token.block && /^\$[A-Za-z_$]/.test(token.text)) {
          add(this.evaluateArgument(token.text.startsWith('$_') ? token.text : token.text.slice(1), scope, depth));
        } else {
          out.push(token);
        }
      } catch (e) {
        if (e instanceof ExprError) throw new ShellError(`${token.text}: ${e.message}`);
        throw e;
      }
    }
    return out;
  }

  private evaluateArgument(source: string, scope: Scope, depth: number): Value {
    const evaluator = new Evaluator({ now: this.now, command: (line, inner) => this.valuesOf(line, inner, depth) });
    return toValue(evaluator.evaluate(parseExpression(source), scope));
  }

  /**
   * Runs one line: a command, or commands joined by `|`, each handed the values of the one
   * before. What the last gives is written to a file by `>`, or left to be shown.
   * `depth` counts the scripts this line is nested in.
   */
  private pipeline(line: string, depth: number, scope: Scope): Outcome {
    const outcome: Outcome = { shown: [], values: [], view: undefined, clear: false, ok: true };

    try {
      const tokens = this.expand(tokenize(line), scope, depth);
      const redirect = takeRedirect(tokens);
      const stages = splitPipeline(tokens);
      if (stages.length === 0) return outcome;
      this.log?.info('shell', `${this.process}${depth > 0 ? ' script' : ''}> ${line.trim()}`);
      // Every command is looked up first, so that a misspelt one runs nothing.
      const commands = stages.map((args) => {
        const first = args.shift()!;
        const name = first.text.toLowerCase();
        const command = COMMANDS.get(ALIASES.get(name) ?? name);
        if (!command) throw new ShellError(`${first.text}: Unknown command${this.programHint(first.text)}`);
        return { command, args };
      });

      return this.carryOn({ line, depth, scope, commands, redirect, outcome }, 0);
    } catch (e) {
      if (!(e instanceof FsError || e instanceof ShellError)) throw e;
      this.log?.warn('shell', `${this.process}> failed: ${e.message}`);
      return { ...outcome, ok: false, error: e.message };
    }
  }

  /**
   * Runs the commands of a line from stage `from` on. A program started by `run` pauses the
   * line: it is kept for resume(), which goes on with what the program wrote, and what was
   * said so far is returned.
   */
  private carryOn(running: RunningLine, from: number): Outcome {
    const { line, depth, scope, commands, redirect, outcome } = running;
    const piped = commands.length > 1;
    try {
      const outer = this.current;
      this.current = line.trim();
      try {
        for (let i = from; i < commands.length; i++) {
          const { command, args } = commands[i]!;
          const input: readonly Value[] = outcome.values;
          const inputView = outcome.view;
          outcome.values = [];
          outcome.view = undefined;
          const ctx = this.context(depth, piped, scope, {
            input,
            inputView,
            emit: (value) => outcome.values.push(value),
            setView: (next) => (outcome.view = next),
            note: (text) => outcome.shown.push(text),
            clear: () => {
              outcome.shown.length = 0;
              outcome.values = [];
              outcome.clear = true;
            },
          });
          const waited = this.waiting;
          outcome.ok = command.run(ctx, args) !== false;
          if (!outcome.ok) break;
          if (this.waiting && !waited) {
            // What runs on writes into outcome.values; the line goes on when it has ended. What
            // came before (a script by execute prints until its first program) is said now.
            this.suspended.push({ kind: 'pipeline', running, next: i + 1 });
            const said: Outcome = { shown: outcome.shown, values: outcome.values, view: outcome.view, clear: outcome.clear, ok: true };
            outcome.shown = [];
            outcome.values = [];
            outcome.view = undefined;
            outcome.clear = false;
            if (redirect) {
              this.writeOut(said, redirect);
              running.redirect = { ...redirect, append: true };
            }
            return said;
          }
        }
      } finally {
        this.current = outer;
      }

      if (outcome.ok && redirect) this.writeOut(outcome, redirect);
      if (!outcome.ok) this.log?.warn('shell', `${this.process}> failed: ${line.trim()}`);
      return outcome;
    } catch (e) {
      if (!(e instanceof FsError || e instanceof ShellError)) throw e;
      this.log?.warn('shell', `${this.process}> failed: ${e.message}`);
      return { ...outcome, ok: false, error: e.message };
    }
  }

  /** Writes the values of a line to the file of its `>`, instead of showing them. */
  private writeOut(outcome: Outcome, redirect: Redirect): void {
    const lines = outcome.view ? outcome.view(outcome.values) : formatValues(outcome.values);
    // Even if the write fails, the values were not meant for the window.
    outcome.values = [];
    outcome.view = undefined;
    this.fs.writeFile(resolvePath(redirect.path, this.cwd), lines.length ? lines.join('\n') + '\n' : '', { append: redirect.append });
  }

  /** The context of one command of a line; `stream` is its end of the pipeline. */
  private context(
    depth: number,
    piped: boolean,
    scope: Scope,
    stream: Pick<CommandContext, 'input' | 'inputView' | 'emit' | 'setView' | 'note' | 'clear'>,
  ): CommandContext {
    const shell = this;
    /** What runs on after the line has returned and hands on nothing is a line of its own. */
    const alone = (command: string) => {
      if (piped) throw new ShellError(`${command}: Cannot be part of a pipeline`);
    };
    const ctx: CommandContext = {
      ...stream,
      fs: this.fs,
      host: this.host,
      now: this.now,
      log: this.log,
      scope,
      values: (line, inner) => this.valuesOf(line, inner, depth),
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
      print: (text) => {
        for (const row of text.split('\n')) stream.emit(row);
      },
      runScript: (text) => {
        alone('execute');
        if (depth >= MAX_SCRIPT_DEPTH) throw new ShellError('Too many nested scripts');
        if (!this.interpreting) return this.startScript(text, new Scope(this.variables), depth + 1, ctx, true);
        // The interpreter runs it in place of the command, so that it may wait for programs.
        try {
          this.nested = { body: parseScript(text, this.parseContext), depth: depth + 1 };
          return true;
        } catch (e) {
          if (!(e instanceof ScriptError)) throw e;
          ctx.print(`${e.message}\nScript stopped at line ${e.line}`);
          return false;
        }
      },
      runProgram: (path, source, programArgs) => {
        const { runProgram } = this.host;
        if (!runProgram) throw new ShellError('run: No window system');
        const pipe = {
          input: stream.input,
          write: (values: Value[]) => {
            for (const value of values) stream.emit(value);
          },
        };
        this.wait('run', () => runProgram(path, source, programArgs, pipe));
      },
      compile: (source, output) => {
        alone('compile');
        const { compile } = this.host;
        if (!compile) throw new ShellError('compile: No window system');
        this.wait('compile', () => compile(source, output));
      },
      do: (request) => {
        alone('do');
        const { do: carry } = this.host;
        if (!carry) throw new ShellError('do: No language model in this system');
        this.wait('do', () => carry(request, { confirm: this.aiMode !== 'yolo' }));
      },
      ask: (messages) => {
        alone('ask');
        const { ask } = this.host;
        if (!ask) throw new ShellError('ask: No language model in this system');
        this.wait('ask', () => ask(messages));
      },
      ping: (target, count) => {
        alone('ping');
        const { ping } = this.host;
        if (!ping) throw new ShellError('ping: No network in this system');
        this.wait('ping', () => ping(target, count));
      },
      talk: (target) => {
        alone('talk');
        const { talk } = this.host;
        if (!talk) throw new ShellError('talk: No network in this system');
        this.wait('talk', () => talk(target));
      },
    };
    return ctx;
  }
}

/** What a command line shows in the window: its notes, its values through its view, its failure. */
function shownLines(outcome: Outcome): string[] {
  const lines = [...outcome.shown, ...(outcome.view ? outcome.view(outcome.values) : formatValues(outcome.values))];
  if (outcome.error !== undefined) lines.push(outcome.error);
  return lines;
}

/** Cuts the tokens of a line at each `|`. Empty for an empty line; a `|` with nothing on a side is refused. */
function splitPipeline(tokens: Token[]): Token[][] {
  if (tokens.length === 0) return [];
  const stages: Token[][] = [[]];
  for (const token of tokens) {
    if (token.pipe) stages.push([]);
    else stages[stages.length - 1]!.push(token);
  }
  if (stages.some((stage) => stage.length === 0)) throw new ShellError('Missing command beside |');
  return stages;
}

/** Removes ">file", ">>file", "> file" or ">> file" from the arguments. The last one wins. */
function takeRedirect(args: Token[]): Redirect | undefined {
  let redirect: Redirect | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.quoted || arg.block || arg.pipe || !arg.text.startsWith('>')) continue;
    const append = arg.text.startsWith('>>');
    let path = arg.text.slice(append ? 2 : 1);
    let count = 1;
    if (path === '') {
      const next = args[i + 1];
      if (!next || next.pipe) throw new ShellError('Required argument missing');
      path = next.text;
      count = 2;
    }
    redirect = { path, append };
    args.splice(i, count);
    i--;
  }
  return redirect;
}
