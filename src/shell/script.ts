import { Callable, ExprError, Parser, Scope, toValue, truthy, type Evaluator, type Expr, type Val } from './expr';
import { commandEnd } from './tokenize';
import type { Value } from './value';

/**
 * Scripts: statements in the style of JavaScript, with Shell commands as statements of their
 * own. A line typed into the Shell is one when it begins with a keyword (`let`, `if`, `for`,
 * ...), a variable, an assignment or a call; a script file run by `execute` always is, and
 * its plain command lines run as they always did.
 *
 *   let big = $(list | where { size > 1000 })
 *   for (const f of big) {
 *     copy $f.path RAM:
 *   }
 *   print(`${big.length} files copied`)
 *
 * A command statement runs to the end of its line. Outside blocks a `;` in it starts a
 * comment, as in AmigaDOS; inside a block a `;` or the `}` that closes the block ends it.
 * A `;` first on its line is a comment to the end of the line. Between other
 * statements `;` or a line end separates.
 *
 * The interpreter is a generator: it runs at once and pauses (yields) where a command starts
 * something the Shell waits for (`run`, `compile`, ...); the Shell keeps it and drives it on
 * from `resume()`, telling it whether that failed. Functions run inside expressions, so the
 * commands in them may not wait.
 */

export type Stmt =
  | { k: 'expr'; line: number; expr: Expr }
  | { k: 'let'; line: number; constant: boolean; decls: [string, Expr | null][] }
  | { k: 'if'; line: number; test: Expr; then: Stmt; else: Stmt | null }
  | { k: 'for'; line: number; name: string; constant: boolean; iterable: Expr; body: Stmt }
  | { k: 'while'; line: number; test: Expr; body: Stmt }
  | { k: 'block'; line: number; body: Stmt[] }
  | { k: 'function'; line: number; name: string; params: string[]; body: Stmt[] }
  | { k: 'return'; line: number; value: Expr | null }
  | { k: 'break' | 'continue'; line: number }
  | { k: 'command'; line: number; text: string };

/** What the parser must know of the world to tell a command from an expression. */
export interface ParseContext {
  isCommand(name: string): boolean;
  isGlobal(name: string): boolean;
  /** Variables the Shell already has. */
  isDeclared(name: string): boolean;
}

/** A script that cannot be read: its message, and where. */
export class ScriptError extends Error {
  constructor(
    message: string,
    readonly line: number,
    /** Of the character, counted from 1 within its line. */
    readonly column: number,
  ) {
    super(message);
    this.name = 'ScriptError';
  }
}

const KEYWORDS = new Set(['let', 'const', 'if', 'else', 'for', 'while', 'function', 'return', 'break', 'continue']);

/** The characters that begin an expression statement rather than a command. */
const EXPRESSION_START = /[([\]"'`\d!+\-.]/;

class StatementParser extends Parser {
  /** Names declared so far, block by block, so that `name = ...` and `name.x` read as code. */
  private readonly declared: Set<string>[] = [new Set()];
  private functions = 0;
  private loops = 0;
  /** How many blocks are open: inside one, a `}` ends a command line. */
  private blocks = 0;

  constructor(
    src: string,
    private readonly context: ParseContext,
  ) {
    super(src);
  }

  private where(pos: number): { line: number; column: number } {
    let line = 1;
    let start = 0;
    for (let i = 0; i < pos && i < this.src.length; i++) {
      if (this.src[i] === '\n') {
        line++;
        start = i + 1;
      }
    }
    return { line, column: pos - start + 1 };
  }

  protected override fail(message: string): never {
    const { line, column } = this.where(this.pos);
    throw new ScriptError(message, line, column);
  }

  program(): Stmt[] {
    const body: Stmt[] = [];
    for (;;) {
      this.blank();
      if (this.pos >= this.src.length) return body;
      body.push(this.statement());
    }
  }

  /** Whether the text is code rather than a command line, judged by how it begins. */
  isCode(): boolean {
    this.blank();
    if (this.pos >= this.src.length) return false;
    return this.kindAt() !== 'command';
  }

  /**
   * Skips blanks, line ends and comments between statements. A `;` first on its line is an
   * AmigaDOS comment to the end of the line; elsewhere it is an empty statement.
   */
  private blank(): void {
    for (;;) {
      this.space();
      if (this.src[this.pos] !== ';') return;
      const lineStart = this.src.lastIndexOf('\n', this.pos - 1) + 1;
      if (this.src.slice(lineStart, this.pos).trim() !== '') {
        this.pos++;
        continue;
      }
      const end = this.src.indexOf('\n', this.pos);
      this.pos = end < 0 ? this.src.length : end;
    }
  }

  private isDeclared(name: string): boolean {
    return this.declared.some((names) => names.has(name)) || this.context.isDeclared(name);
  }

  private declare(name: string): void {
    this.declared[this.declared.length - 1]!.add(name);
  }

  /** What the statement at hand is: a keyword's, an expression or a command. Takes nothing. */
  private kindAt(): 'keyword' | 'expression' | 'command' {
    const start = this.pos;
    const c = this.src[this.pos] ?? '';
    if (c === '{') return 'keyword';
    if (this.src.startsWith('$(', this.pos) || EXPRESSION_START.test(c)) return 'expression';
    const word = this.identifier();
    const after = this.src.slice(this.pos).match(/^[ \t]*(\S{0,3})/)![1]!;
    this.pos = start;
    if (word === null) return 'command';
    // `break 4` is the Amiga's kill; a `break` alone ends a loop.
    if (word === 'break' && !/^[ \t]*(;|\n|}|$)/.test(this.src.slice(this.pos + word.length))) return 'command';
    if (KEYWORDS.has(word)) return 'keyword';
    if (this.isDeclared(word)) return 'expression';
    if (this.context.isCommand(word)) return 'command';
    const assigns = /^(=(?![=>])|[+\-*/%]=|\*\*=|\?\?=|\+\+|--|\()/.test(after);
    if (assigns || this.context.isGlobal(word)) return 'expression';
    return 'command';
  }

  private statement(): Stmt {
    this.blank();
    const line = this.where(this.pos).line;
    if (this.src[this.pos] === '}') this.fail('Unexpected "}"');
    const kind = this.kindAt();
    if (kind === 'command') return this.command(line);
    if (kind === 'expression') {
      const expr = this.expression();
      this.end();
      return { k: 'expr', line, expr };
    }
    if (this.eat('{')) return { k: 'block', line, body: this.blockBody() };
    const word = this.identifier()!;
    switch (word) {
      case 'let':
      case 'const':
        return this.declaration(word === 'const', line);
      case 'if': {
        this.expect('(');
        const test = this.expression();
        this.expect(')');
        const then = this.statement();
        const start = this.pos;
        this.blank();
        if (this.identifier() === 'else') return { k: 'if', line, test, then, else: this.statement() };
        this.pos = start;
        return { k: 'if', line, test, then, else: null };
      }
      case 'for': {
        this.expect('(');
        const start = this.pos;
        const declaration = this.identifier();
        const constant = declaration === 'const';
        if (declaration !== 'let' && declaration !== 'const') this.pos = start;
        const name = this.identifier();
        if (name === null) this.fail('A loop needs a name for its item: for (const f of ...)');
        this.space();
        const at = this.pos;
        if (this.identifier() !== 'of') {
          this.pos = at;
          this.fail('Only for (... of ...) loops are known');
        }
        const iterable = this.expression();
        this.expect(')');
        return { k: 'for', line, name, constant, iterable, body: this.loopBody([name]) };
      }
      case 'while': {
        this.expect('(');
        const test = this.expression();
        this.expect(')');
        return { k: 'while', line, test, body: this.loopBody([]) };
      }
      case 'function': {
        const name = this.identifier();
        if (name === null) this.fail('A function needs a name');
        this.declare(name);
        this.expect('(');
        const params: string[] = [];
        if (!this.eat(')')) {
          do {
            const param = this.identifier();
            if (param === null) this.unexpected();
            params.push(param);
          } while (this.eat(','));
          this.expect(')');
        }
        this.expect('{');
        const loops = this.loops;
        this.loops = 0;
        this.functions++;
        this.declared.push(new Set(params));
        const body = this.blockBody(false);
        this.declared.pop();
        this.functions--;
        this.loops = loops;
        return { k: 'function', line, name, params, body };
      }
      case 'return': {
        if (this.functions === 0) this.fail('return outside a function');
        const value = this.atEnd() ? null : this.expression();
        this.end();
        return { k: 'return', line, value };
      }
      case 'break':
      case 'continue':
        if (this.loops === 0) this.fail(`${word} outside a loop`);
        this.end();
        return { k: word, line };
    }
    return this.fail(`Unexpected "${word}"`);
  }

  private loopBody(names: string[]): Stmt {
    this.loops++;
    this.declared.push(new Set(names));
    const body = this.statement();
    this.declared.pop();
    this.loops--;
    return body;
  }

  /** The statements up to the `}` that closes a block whose `{` was taken. */
  private blockBody(scoped = true): Stmt[] {
    if (scoped) this.declared.push(new Set());
    this.blocks++;
    const body: Stmt[] = [];
    for (;;) {
      this.blank();
      if (this.src[this.pos] === '}') {
        this.pos++;
        break;
      }
      if (this.pos >= this.src.length) this.fail('Missing "}"');
      body.push(this.statement());
    }
    this.blocks--;
    if (scoped) this.declared.pop();
    return body;
  }

  private declaration(constant: boolean, line: number): Stmt {
    const decls: [string, Expr | null][] = [];
    do {
      const name = this.identifier();
      if (name === null || KEYWORDS.has(name)) this.fail(`A name must follow ${constant ? 'const' : 'let'}`);
      const value = this.eat('=') ? this.expression() : null;
      if (constant && value === null) this.fail(`The constant ${name} needs a value`);
      this.declare(name);
      decls.push([name, value]);
    } while (this.eat(','));
    this.end();
    return { k: 'let', line, constant, decls };
  }

  /** Whether the statement ends here: a line end, `;`, `}` or the end of the text. */
  private atEnd(): boolean {
    const rest = this.src.slice(this.pos).match(/^[ \t]*(\/\/[^\n]*)?(.?)/s)!;
    return ['', '\n', '\r', ';', '}'].includes(rest[2]!);
  }

  /** Ends a statement that is not a command: a line end or `;` is taken, `}` is left. */
  private end(): void {
    if (!this.atEnd()) this.unexpected();
    const rest = this.src.slice(this.pos).match(/^[ \t]*(\/\/[^\n]*)?/)!;
    this.pos += rest[0].length;
    if (this.src[this.pos] === ';' || this.src[this.pos] === '\n') this.pos++;
  }

  private command(line: number): Stmt {
    // Inside a block `;` ends a command as it ends any statement; outside, it is a comment.
    const inside = this.blocks > 0;
    const end = commandEnd(this.src, this.pos, inside ? '\n};' : '\n', !inside);
    const text = this.src.slice(this.pos, end).trim();
    this.pos = end;
    if (inside && this.src[this.pos] === ';') this.pos++;
    if (text === '') this.unexpected();
    return { k: 'command', line, text };
  }
}

/** Reads a script. Throws ScriptError, which says where, for anything else. */
export function parseScript(source: string, context: ParseContext): Stmt[] {
  try {
    return new StatementParser(source, context).program();
  } catch (e) {
    // The expression parser words its own errors; they get the place of the statement parser.
    if (e instanceof ExprError) throw new ScriptError(e.message, 1, 1);
    throw e;
  }
}

/** Whether a line typed into the Shell is a statement (code) rather than a command line. */
export function isCode(line: string, context: ParseContext): boolean {
  return new StatementParser(line, context).isCode();
}

/** What running a script needs of the Shell. */
export interface ScriptHost {
  /**
   * Runs a command line, printing what it shows. `waits` when it started something the
   * script must wait for; `canWait` false refuses that (in a function).
   */
  command(text: string, scope: Scope, depth: number, canWait: boolean): { ok: boolean; waits: boolean };
  /** The script that the last command handed over to be run in its place (`execute`), if any. */
  takeNested(): { body: Stmt[]; depth: number } | null;
  print(text: string): void;
  /** Shows the value of an expression statement. */
  show(value: Value): void;
}

/** A statement failed: the script stops. With a message when nothing has said why yet. */
class Stop {
  constructor(
    readonly line: number,
    readonly message?: string,
  ) {}
}

/** break, continue and return, on their way to the loop or function they leave. */
class Jump {
  constructor(
    readonly kind: 'break' | 'continue' | 'return',
    readonly value: Val = null,
  ) {}
}

/** How long a script may run without waiting for anything, in milliseconds. */
export const SCRIPT_PATIENCE = 5000;

/** What the generator yields: a program was started, and the script waits for its end. */
export type Pause = 'wait';

export class Interpreter {
  private ticks = 0;
  private since = Date.now();
  /** Functions under way: their commands may not wait. */
  private inFunctions = 0;

  constructor(
    private readonly evaluator: Evaluator,
    private readonly host: ScriptHost,
  ) {}

  /** To be called whenever the script is driven on: its time without waiting begins anew. */
  awake(): void {
    this.since = Date.now();
  }

  /**
   * Runs a script; yields where it waits for a program and is given back whether that
   * failed. Returns whether it went through. A `file` says at which line it stopped.
   */
  *run(body: Stmt[], scope: Scope, depth: number, file: boolean): Generator<Pause, boolean, boolean> {
    try {
      this.hoist(body, scope);
      for (const stmt of body) yield* this.exec(stmt, scope, depth);
      return true;
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      if (e.message !== undefined) this.host.print(e.message);
      if (file) this.host.print(`Script stopped at line ${e.line}`);
      return false;
    }
  }

  private tick(line: number): void {
    if (++this.ticks % 256 !== 0) return;
    if (Date.now() - this.since > SCRIPT_PATIENCE) {
      throw new Stop(line, `The script ran for ${SCRIPT_PATIENCE / 1000} seconds without waiting for anything and was stopped`);
    }
  }

  private value(expr: Expr, scope: Scope, line: number): Val {
    try {
      return this.evaluator.evaluate(expr, scope);
    } catch (e) {
      if (e instanceof ExprError) throw new Stop(line, e.message);
      throw e;
    }
  }

  /** Functions can be called before the line that declares them, in their block. */
  private hoist(body: Stmt[], scope: Scope): void {
    for (const stmt of body) if (stmt.k === 'function') scope.declare(stmt.name, this.makeFunction(stmt, scope));
  }

  private makeFunction(stmt: Extract<Stmt, { k: 'function' }>, closure: Scope): Callable {
    return new Callable(stmt.name, (args) => {
      const scope = new Scope(closure);
      stmt.params.forEach((param, i) => scope.declare(param, args[i] ?? null));
      this.hoist(stmt.body, scope);
      this.inFunctions++;
      try {
        for (const inner of stmt.body) {
          const run = this.exec(inner, scope, 0);
          // Nothing in a function waits (its commands may not), so it runs to its end at once.
          if (!run.next().done) throw new Stop(inner.line, 'A function cannot wait for a program');
        }
        return null;
      } catch (e) {
        if (e instanceof Jump && e.kind === 'return') return e.value;
        throw e;
      } finally {
        this.inFunctions--;
      }
    });
  }

  private *block(body: Stmt[], scope: Scope, depth: number): Generator<Pause, void, boolean> {
    const inner = new Scope(scope);
    this.hoist(body, inner);
    for (const stmt of body) yield* this.exec(stmt, inner, depth);
  }

  private *exec(stmt: Stmt, scope: Scope, depth: number): Generator<Pause, void, boolean> {
    this.tick(stmt.line);
    switch (stmt.k) {
      case 'expr': {
        const value = this.value(stmt.expr, scope, stmt.line);
        const quiet = stmt.expr.k === 'assign' || stmt.expr.k === 'update';
        if (!quiet && value !== null) this.host.show(this.leaving(value, stmt.line));
        return;
      }
      case 'let':
        for (const [name, init] of stmt.decls) scope.declare(name, init === null ? null : this.value(init, scope, stmt.line), stmt.constant);
        return;
      case 'if':
        if (truthy(this.value(stmt.test, scope, stmt.line))) yield* this.exec(stmt.then, new Scope(scope), depth);
        else if (stmt.else) yield* this.exec(stmt.else, new Scope(scope), depth);
        return;
      case 'for': {
        const items = this.value(stmt.iterable, scope, stmt.line);
        const list = typeof items === 'string' ? [...items] : items;
        if (!Array.isArray(list)) throw new Stop(stmt.line, 'for (... of ...) needs an array or text');
        for (const item of list) {
          this.tick(stmt.line);
          const inner = new Scope(scope);
          inner.declare(stmt.name, item, stmt.constant);
          try {
            yield* this.exec(stmt.body, inner, depth);
          } catch (e) {
            if (!(e instanceof Jump) || e.kind === 'return') throw e;
            if (e.kind === 'break') break;
          }
        }
        return;
      }
      case 'while':
        while (truthy(this.value(stmt.test, scope, stmt.line))) {
          this.tick(stmt.line);
          try {
            yield* this.exec(stmt.body, new Scope(scope), depth);
          } catch (e) {
            if (!(e instanceof Jump) || e.kind === 'return') throw e;
            if (e.kind === 'break') break;
          }
        }
        return;
      case 'block':
        yield* this.block(stmt.body, scope, depth);
        return;
      case 'function':
        return; // declared already, by hoist()
      case 'return':
        throw new Jump('return', stmt.value === null ? null : this.value(stmt.value, scope, stmt.line));
      case 'break':
      case 'continue':
        throw new Jump(stmt.k);
      case 'command': {
        const { ok, waits } = this.host.command(stmt.text, scope, depth, this.inFunctions === 0);
        if (waits) {
          const failed = yield 'wait';
          this.awake();
          if (failed) throw new Stop(stmt.line);
        }
        const nested = this.host.takeNested();
        if (nested) {
          const scriptScope = new Scope(scope);
          if (!(yield* this.run(nested.body, scriptScope, nested.depth, true))) throw new Stop(stmt.line);
        }
        if (!ok) throw new Stop(stmt.line);
        return;
      }
    }
  }

  private leaving(value: Val, line: number): Value {
    try {
      return toValue(value);
    } catch (e) {
      if (e instanceof ExprError) throw new Stop(line, e.message);
      throw e;
    }
  }
}
