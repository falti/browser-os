import { formatDate } from './date';
import { commandEnd } from './tokenize';
import { isRecord, type JsonRecord, type Value } from './value';

/**
 * Expressions in the style of JavaScript, for the blocks of `where`, `each`, `sort` and
 * `group`: parsed and evaluated here, never handed to the browser's `eval`. Values are JSON
 * values plus functions (arrows, methods and the globals below), which never leave an
 * expression. There are no prototypes, no assignment and no loops; a field, method or
 * global that is not here does not exist.
 *
 * Unlike JavaScript: `==` is `===` and compares arrays and records by content, a missing
 * field or any field of null is null (never an error), arithmetic needs numbers (`+` also
 * joins text) and gives null where JavaScript would give NaN or Infinity, `<` and the like
 * are false unless both sides are numbers or both text, and text of an array or a record is
 * its JSON.
 *
 * A bare name is a variable (`$_` is the item at hand), else a field of the item, else a
 * global: `like(text, "*.txt")`, `now()`, `date(ms)`, `Number`, `String`, `Boolean`, `Math`,
 * `JSON`, `Object`, `Array`.
 */

export class ExprError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExprError';
  }
}

export type Expr =
  | { k: 'lit'; value: Value }
  | { k: 'name'; name: string }
  | { k: 'template'; parts: (string | Expr)[] }
  | { k: 'array'; items: Expr[] }
  | { k: 'object'; entries: [string, Expr][] }
  | { k: 'member'; object: Expr; key: Expr }
  | { k: 'call'; callee: Expr; args: Expr[] }
  | { k: 'arrow'; params: string[]; body: Expr }
  | { k: 'unary'; op: string; arg: Expr }
  | { k: 'binary'; op: string; left: Expr; right: Expr }
  | { k: 'cond'; test: Expr; then: Expr; else: Expr }
  /** `$( line )`: the values of a command line, as an array. */
  | { k: 'command'; line: string }
  | { k: 'assign'; op: string; target: Expr; value: Expr }
  | { k: 'update'; op: '++' | '--'; prefix: boolean; target: Expr };

/** Something that can be called: a global, a method bound to its value, or an arrow. */
export class Callable {
  constructor(
    readonly name: string,
    readonly call: (args: Val[]) => Val,
  ) {}
}

/** A group of globals reached with a dot, such as `Math`. */
class Namespace {
  constructor(
    readonly name: string,
    readonly members: Map<string, Val>,
  ) {}
}

/** What an expression may work with inside: JSON values and functions. */
export type Val = Value | Callable | Namespace;

/** How long one evaluation may take, in steps, so that no expression can hold the Shell up. */
const MAX_STEPS = 1_000_000;

// ---------------------------------------------------------------------------------------
// Parsing

/** Longest first, so that the longest that fits is taken. */
const OPERATORS = [
  '===', '!==', '**=', '??=', '...',
  '**', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '=>', '+=', '-=', '*=', '/=', '%=', '++', '--',
  '+', '-', '*', '/', '%', '<', '>', '!', '?', ':', '.', ',', '(', ')', '[', ']', '{', '}', '=',
];

const ASSIGNMENTS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '??=']);

const PRECEDENCE: Record<string, number> = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '==': 4,
  '!=': 4,
  '===': 4,
  '!==': 4,
  '<': 5,
  '>': 5,
  '<=': 5,
  '>=': 5,
  '+': 6,
  '-': 6,
  '*': 7,
  '/': 7,
  '%': 7,
  '**': 8,
};

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', b: '\b', f: '\f', v: '\v' };

const IDENTIFIER = /[A-Za-z_$][\w$]*/y;
const NUMBER = /(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;

export class Parser {
  protected pos = 0;

  constructor(protected readonly src: string) {}

  parseAll(): Expr {
    const expr = this.expression();
    this.space();
    if (this.pos < this.src.length) this.unexpected();
    return expr;
  }

  protected fail(message: string): never {
    throw new ExprError(`${message} (character ${this.pos + 1})`);
  }

  protected unexpected(): never {
    this.space();
    if (this.pos >= this.src.length) this.fail('Unexpected end');
    this.fail(`Unexpected "${this.src[this.pos]}"`);
  }

  /** Skips blanks, line ends and comments. */
  protected space(): void {
    for (;;) {
      const c = this.src[this.pos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') this.pos++;
      else if (this.src.startsWith('//', this.pos)) {
        const end = this.src.indexOf('\n', this.pos);
        this.pos = end < 0 ? this.src.length : end;
      } else if (this.src.startsWith('/*', this.pos)) {
        const end = this.src.indexOf('*/', this.pos + 2);
        if (end < 0) this.fail('Comment without its end');
        this.pos = end + 2;
      } else return;
    }
  }

  /**
   * The operator or punctuation at hand, the longest that fits, without taking it; the blanks
   * before it are taken. When none is there, nothing is taken, so that a line end stays to
   * end a statement.
   */
  protected peekOp(): string | null {
    const start = this.pos;
    this.space();
    for (const op of OPERATORS) if (this.src.startsWith(op, this.pos)) return op;
    this.pos = start;
    return null;
  }

  protected eat(op: string): boolean {
    const start = this.pos;
    if (this.peekOp() !== op) {
      this.pos = start;
      return false;
    }
    this.pos += op.length;
    return true;
  }

  protected expect(op: string): void {
    if (!this.eat(op)) {
      this.space();
      if (this.pos >= this.src.length) this.fail(`Missing "${op}"`);
      this.fail(`Expected "${op}" instead of "${this.src[this.pos]}"`);
    }
  }

  protected identifier(): string | null {
    this.space();
    IDENTIFIER.lastIndex = this.pos;
    const match = IDENTIFIER.exec(this.src);
    if (!match) return null;
    this.pos += match[0].length;
    return match[0];
  }

  /** An arrow function, if one begins here; otherwise nothing is taken. */
  protected arrow(): Expr | null {
    const start = this.pos;
    const params: string[] = [];
    if (this.eat('(')) {
      if (!this.eat(')')) {
        do {
          const name = this.identifier();
          if (name === null) {
            this.pos = start;
            return null;
          }
          params.push(name);
        } while (this.eat(','));
        if (!this.eat(')')) {
          this.pos = start;
          return null;
        }
      }
    } else {
      const name = this.identifier();
      if (name === null) return null;
      params.push(name);
    }
    if (!this.eat('=>')) {
      this.pos = start;
      return null;
    }
    if (this.peekOp() === '{') this.fail('An arrow function here has an expression, not a block, behind =>');
    return { k: 'arrow', params, body: this.expression() };
  }

  expression(): Expr {
    return this.arrow() ?? this.assignment();
  }

  protected assignable(expr: Expr): void {
    if (expr.k !== 'name' && expr.k !== 'member') this.fail('Only a name, a field or an item can be set');
  }

  protected assignment(): Expr {
    const target = this.conditional();
    const op = this.peekOp();
    if (op === null || !ASSIGNMENTS.has(op)) return target;
    this.assignable(target);
    this.pos += op.length;
    return { k: 'assign', op, target, value: this.expression() };
  }

  protected conditional(): Expr {
    const test = this.binary(0);
    if (!this.eat('?')) return test;
    const then = this.expression();
    this.expect(':');
    return { k: 'cond', test, then, else: this.expression() };
  }

  protected binary(min: number): Expr {
    let left = this.unary();
    for (;;) {
      const op = this.peekOp();
      const precedence = op === null ? undefined : PRECEDENCE[op];
      if (precedence === undefined || precedence <= min) return left;
      this.pos += op!.length;
      // ** groups to the right, everything else to the left.
      const right = this.binary(op === '**' ? precedence - 1 : precedence);
      left = { k: 'binary', op: op!, left, right };
    }
  }

  protected unary(): Expr {
    const op = this.peekOp();
    if (op === '++' || op === '--') {
      this.pos += 2;
      const target = this.unary();
      this.assignable(target);
      return { k: 'update', op, prefix: true, target };
    }
    if (op === '!' || op === '-' || op === '+') {
      this.pos++;
      return { k: 'unary', op, arg: this.unary() };
    }
    const start = this.pos;
    if (this.identifier() === 'typeof') return { k: 'unary', op: 'typeof', arg: this.unary() };
    this.pos = start;
    const expr = this.postfix(this.primary());
    const after = this.peekOp();
    if (after !== '++' && after !== '--') return expr;
    this.assignable(expr);
    this.pos += 2;
    return { k: 'update', op: after, prefix: false, target: expr };
  }

  protected postfix(expr: Expr): Expr {
    for (;;) {
      const op = this.peekOp();
      if (op === '.' || op === '?.') {
        this.pos += op.length;
        if (op === '?.' && this.peekOp() === '[') continue;
        if (op === '?.' && this.peekOp() === '(') continue;
        const name = this.identifier();
        if (name === null) this.unexpected();
        expr = { k: 'member', object: expr, key: { k: 'lit', value: name } };
      } else if (op === '[') {
        this.pos++;
        const key = this.expression();
        this.expect(']');
        expr = { k: 'member', object: expr, key };
      } else if (op === '(') {
        this.pos++;
        expr = { k: 'call', callee: expr, args: this.list(')') };
      } else return expr;
    }
  }

  /** Expressions separated by commas up to `close`; a comma before it is allowed. */
  protected list(close: string): Expr[] {
    const items: Expr[] = [];
    while (!this.eat(close)) {
      items.push(this.expression());
      if (!this.eat(',')) {
        this.expect(close);
        break;
      }
    }
    return items;
  }

  protected primary(): Expr {
    this.space();
    const c = this.src[this.pos];
    if (c === undefined) this.unexpected();
    if (c === '"' || c === "'") return { k: 'lit', value: this.string(c) };
    if (c === '`') return this.template();
    NUMBER.lastIndex = this.pos;
    const number = /[\d.]/.test(c) ? NUMBER.exec(this.src) : null;
    if (number) {
      this.pos += number[0].length;
      return { k: 'lit', value: Number(number[0]) };
    }
    if (this.src.startsWith('$(', this.pos)) {
      const end = commandEnd(this.src, this.pos + 2, ')');
      if (end >= this.src.length) this.fail('Missing ")" of $(');
      const line = this.src.slice(this.pos + 2, end);
      this.pos = end + 1;
      return { k: 'command', line };
    }
    if (this.eat('(')) {
      const expr = this.expression();
      this.expect(')');
      return expr;
    }
    if (this.eat('[')) return { k: 'array', items: this.list(']') };
    if (this.eat('{')) return this.object();
    const name = this.identifier();
    if (name === null) this.unexpected();
    if (name === 'true') return { k: 'lit', value: true };
    if (name === 'false') return { k: 'lit', value: false };
    if (name === 'null' || name === 'undefined') return { k: 'lit', value: null };
    return { k: 'name', name };
  }

  protected object(): Expr {
    const entries: [string, Expr][] = [];
    while (!this.eat('}')) {
      this.space();
      const c = this.src[this.pos];
      let key: string | null;
      if (c === '"' || c === "'") key = this.string(c);
      else {
        NUMBER.lastIndex = this.pos;
        const number = c !== undefined && /\d/.test(c) ? NUMBER.exec(this.src) : null;
        if (number) {
          this.pos += number[0].length;
          key = String(Number(number[0]));
        } else key = this.identifier();
      }
      if (key === null) this.unexpected();
      // { name } is short for { name: name }.
      entries.push([key, this.eat(':') ? this.expression() : { k: 'name', name: key }]);
      if (!this.eat(',')) {
        this.expect('}');
        break;
      }
    }
    return { k: 'object', entries };
  }

  protected escape(): string {
    const c = this.src[this.pos++];
    if (c === undefined) this.fail('Text without its end');
    if (c === 'u') {
      const match = /^\{([0-9a-fA-F]{1,6})\}|^([0-9a-fA-F]{4})/.exec(this.src.slice(this.pos));
      if (!match) this.fail('Bad \\u escape');
      this.pos += match[0].length;
      const code = parseInt(match[1] ?? match[2]!, 16);
      if (code > 0x10ffff) this.fail('Bad \\u escape');
      return String.fromCodePoint(code);
    }
    return ESCAPES[c] ?? c;
  }

  protected string(quote: string): string {
    this.pos++;
    let text = '';
    for (;;) {
      const c = this.src[this.pos++];
      if (c === undefined) this.fail('Text without its end');
      if (c === quote) return text;
      text += c === '\\' ? this.escape() : c;
    }
  }

  protected template(): Expr {
    this.pos++;
    const parts: (string | Expr)[] = [];
    let text = '';
    for (;;) {
      const c = this.src[this.pos++];
      if (c === undefined) this.fail('Text without its end');
      if (c === '`') break;
      if (c === '\\') text += this.escape();
      else if (c === '$' && this.src[this.pos] === '{') {
        this.pos++;
        if (text) parts.push(text);
        text = '';
        parts.push(this.expression());
        this.expect('}');
      } else text += c;
    }
    if (text) parts.push(text);
    return { k: 'template', parts };
  }
}

/** Reads an expression; throws ExprError, whose message says where, for anything else. */
export function parseExpression(source: string): Expr {
  return new Parser(source).parseAll();
}

// ---------------------------------------------------------------------------------------
// Values

export function truthy(value: Val): boolean {
  return !(value === null || value === false || value === 0 || value === '' || (typeof value === 'number' && Number.isNaN(value)));
}

/** A value as text, the way `+` and templates join it. */
export function toText(value: Val): string {
  if (typeof value === 'string') return value;
  if (value instanceof Callable) return `function ${value.name}`;
  if (value instanceof Namespace) return value.name;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** A record, and not one of the functions or groups of globals that only live in here. */
function isPlain(value: Val | undefined): value is JsonRecord {
  return value instanceof Callable || value instanceof Namespace ? false : isRecord(value);
}

export function deepEqual(a: Val, b: Val): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]!));
  if (isPlain(a) && isPlain(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((key) => Object.hasOwn(b, key) && deepEqual(a[key]!, b[key]!));
  }
  return false;
}

/** A value that is to leave the expression: functions cannot. */
export function toValue(value: Val): Value {
  if (value instanceof Callable || value instanceof Namespace) throw new ExprError(`${toText(value)} is not a value`);
  return value;
}

const finite = (n: number): Value => (Number.isFinite(n) ? n : null);

/** The order of values for `sort`: null, false, true, numbers, text (case aside), arrays, records. */
export function compareValues(a: Value, b: Value): number {
  const rank = (v: Value) => (v === null ? 0 : typeof v === 'boolean' ? 1 : typeof v === 'number' ? 2 : typeof v === 'string' ? 3 : Array.isArray(v) ? 4 : 5);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean') return Number(a) - Number(b);
  const ta = typeof a === 'string' ? a : JSON.stringify(a);
  const tb = typeof b === 'string' ? b : JSON.stringify(b);
  const la = ta.toLowerCase();
  const lb = tb.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return ta < tb ? -1 : ta > tb ? 1 : 0;
}

/** AmigaDOS-like matching, case aside: `*` any text, `?` one character. */
export function like(text: string, pattern: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${source}$`, 'is').test(text);
}

// ---------------------------------------------------------------------------------------
// Evaluation

export interface EvalEnv {
  /** The variables of the script or the Shell around, looked at after the item's fields. */
  scope?: Scope;
  /** The system clock, for `now()`. */
  now?: () => number;
  /** Runs a command line for `$( )` (with the variables at hand) and gives its values; without it `$( )` is refused. */
  command?: (line: string, scope: Scope) => Value[];
  /** Where the global `print()` writes; without it there is no `print`. */
  print?: (text: string) => void;
}

interface Binding {
  value: Val;
  constant: boolean;
}

/**
 * Variables: those of one block, and the scope around it. A scope made for an item (`$_`)
 * also finds the item's fields, after its own variables and before those further out.
 */
export class Scope {
  private readonly vars = new Map<string, Binding>();

  constructor(
    readonly parent?: Scope,
    private readonly item?: { value: Value },
  ) {}

  declare(name: string, value: Val, constant = false): void {
    this.vars.set(name, { value, constant });
  }

  /** Whether a variable of that name is declared here or further out. */
  has(name: string): boolean {
    return this.binding(name) !== undefined;
  }

  binding(name: string): Binding | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const found = s.vars.get(name);
      if (found) return found;
    }
    return undefined;
  }

  /** A variable, or a field of an item, by name; undefined when there is neither. */
  lookup(name: string): Val | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const found = s.vars.get(name);
      if (found) return found.value;
      const item = s.item?.value;
      if (item !== undefined && isRecord(item) && Object.hasOwn(item, name)) return item[name]!;
    }
    return undefined;
  }
}

const num = (value: Val, what: string): number => {
  if (typeof value !== 'number') throw new ExprError(`${what} needs a number, not ${toText(value)}`);
  return value;
};
const str = (value: Val, what: string): string => {
  if (typeof value !== 'string') throw new ExprError(`${what} needs text, not ${toText(value)}`);
  return value;
};
const fn = (value: Val, what: string): Callable => {
  if (!(value instanceof Callable)) throw new ExprError(`${what} needs a function, not ${toText(value)}`);
  return value;
};
const optionalNumber = (value: Val | undefined, what: string): number | undefined => (value === undefined || value === null ? undefined : num(value, what));

function typeOf(value: Val): string {
  if (value instanceof Callable) return 'function';
  if (value === null || typeof value === 'object') return 'object';
  return typeof value;
}

function toNumber(value: Val): Value {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return Number(value);
  if (value === null) return 0;
  if (typeof value === 'string') {
    const n = value.trim() === '' ? 0 : Number(value);
    return finite(n);
  }
  return null;
}

/** Copies a record without letting a key such as "__proto__" do anything but be a key. */
function record(entries: [string, Value][]): JsonRecord {
  return Object.fromEntries(entries) as JsonRecord;
}

export class Evaluator {
  private steps = 0;
  /** How many evaluations are under way, one inside the other (a function in an expression). */
  private active = 0;
  private readonly globals: ReadonlyMap<string, Val>;

  constructor(private readonly env: EvalEnv) {
    const globals = makeGlobals(env.now ?? Date.now);
    const { print } = env;
    if (print) globals.set('print', new Callable('print', (args) => (print(args.map(toText).join(' ')), null)));
    this.globals = globals;
  }

  /** Whether `name` is a global: `like`, `Math`, `print`, ... */
  isGlobal(name: string): boolean {
    return this.globals.has(name);
  }

  step(): void {
    if (++this.steps > MAX_STEPS) throw new ExprError('The expression takes too long');
  }

  private lookup(name: string, scope: Scope): Val {
    return scope.lookup(name) ?? this.globals.get(name) ?? null;
  }

  /**
   * Evaluates `expr` in `scope`. The count of steps begins anew unless this is an
   * evaluation inside another (a function called from an expression).
   */
  evaluate(expr: Expr, scope: Scope): Val {
    if (this.active++ === 0) this.steps = 0;
    try {
      return this.eval(expr, scope);
    } finally {
      this.active--;
    }
  }

  eval(expr: Expr, scope: Scope): Val {
    this.step();
    switch (expr.k) {
      case 'lit':
        return expr.value;
      case 'name':
        return this.lookup(expr.name, scope);
      case 'template':
        return expr.parts.map((part) => (typeof part === 'string' ? part : toText(this.eval(part, scope)))).join('');
      case 'array':
        return expr.items.map((item) => toValue(this.eval(item, scope)));
      case 'object':
        return record(expr.entries.map(([key, value]) => [key, toValue(this.eval(value, scope))]));
      case 'member':
        return this.member(this.eval(expr.object, scope), this.eval(expr.key, scope));
      case 'call': {
        const callee = this.eval(expr.callee, scope);
        if (!(callee instanceof Callable)) throw new ExprError(`${describe(expr.callee)} is not a function`);
        return callee.call(expr.args.map((arg) => this.eval(arg, scope)));
      }
      case 'arrow':
        return new Callable('arrow', (args) => {
          const inner = new Scope(scope);
          expr.params.forEach((param, i) => inner.declare(param, args[i] ?? null));
          return this.eval(expr.body, inner);
        });
      case 'command': {
        if (!this.env.command) throw new ExprError('$( ) cannot be used here');
        return this.env.command(expr.line, scope);
      }
      case 'assign': {
        const value = this.eval(expr.value, scope);
        if (expr.op === '=') return this.store(expr.target, value, scope);
        const current = this.eval(expr.target, scope);
        if (expr.op === '??=') return current === null ? this.store(expr.target, value, scope) : current;
        return this.store(expr.target, this.operate(expr.op.slice(0, -1), current, value), scope);
      }
      case 'update': {
        const current = num(this.eval(expr.target, scope), expr.op);
        const next = expr.op === '++' ? current + 1 : current - 1;
        this.store(expr.target, next, scope);
        return expr.prefix ? next : current;
      }
      case 'unary': {
        const value = this.eval(expr.arg, scope);
        if (expr.op === '!') return !truthy(value);
        if (expr.op === 'typeof') return typeOf(value);
        if (expr.op === '+') return toNumber(value);
        return finite(-num(value, 'Unary -'));
      }
      case 'cond':
        return truthy(this.eval(expr.test, scope)) ? this.eval(expr.then, scope) : this.eval(expr.else, scope);
      case 'binary':
        return this.binary(expr.op, expr.left, expr.right, scope);
    }
  }

  /** Sets a variable, a field of a record or an item of an array; gives the value back. */
  private store(target: Expr, value: Val, scope: Scope): Val {
    if (target.k === 'name') {
      const binding = scope.binding(target.name);
      if (!binding) throw new ExprError(`${target.name} is not declared; use let`);
      if (binding.constant) throw new ExprError(`${target.name} is a constant`);
      binding.value = value;
      return value;
    }
    if (target.k !== 'member') throw new ExprError('Only a name, a field or an item can be set');
    const object = this.eval(target.object, scope);
    const key = this.eval(target.key, scope);
    if (Array.isArray(object)) {
      if (typeof key !== 'number' || !Number.isInteger(key) || key < 0 || key > object.length) {
        throw new ExprError(`An array of ${object.length} has no place ${toText(key)}`);
      }
      object[key] = toValue(value);
      return value;
    }
    if (!isPlain(object)) throw new ExprError(`${describe(target.object)} is not a record or an array`);
    // A data property of its own, whatever the key: "__proto__" too is only a key.
    Object.defineProperty(object, toText(key), { value: toValue(value), writable: true, enumerable: true, configurable: true });
    return value;
  }

  private binary(op: string, leftExpr: Expr, rightExpr: Expr, scope: Scope): Val {
    const left = this.eval(leftExpr, scope);
    if (op === '&&') return truthy(left) ? this.eval(rightExpr, scope) : left;
    if (op === '||') return truthy(left) ? left : this.eval(rightExpr, scope);
    if (op === '??') return left === null ? this.eval(rightExpr, scope) : left;
    return this.operate(op, left, this.eval(rightExpr, scope));
  }

  private operate(op: string, left: Val, right: Val): Val {
    switch (op) {
      case '==':
      case '===':
        return deepEqual(left, right);
      case '!=':
      case '!==':
        return !deepEqual(left, right);
      case '<':
      case '>':
      case '<=':
      case '>=': {
        const comparable = (typeof left === 'number' && typeof right === 'number') || (typeof left === 'string' && typeof right === 'string');
        if (!comparable) return false;
        const [a, b] = [left, right] as [number, number];
        return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
      }
      case '+':
        if (typeof left === 'number' && typeof right === 'number') return finite(left + right);
        if (typeof left === 'string' || typeof right === 'string') return toText(left) + toText(right);
        throw new ExprError(`+ needs numbers or text, not ${toText(left)} and ${toText(right)}`);
    }
    const a = num(left, op);
    const b = num(right, op);
    switch (op) {
      case '-':
        return finite(a - b);
      case '*':
        return finite(a * b);
      case '/':
        return finite(a / b);
      case '%':
        return finite(a % b);
      case '**':
        return finite(a ** b);
    }
    throw new ExprError(`Unknown operator ${op}`);
  }

  private member(object: Val, key: Val): Val {
    if (object instanceof Namespace) return typeof key === 'string' ? (object.members.get(key) ?? null) : null;
    if (typeof object === 'string') {
      if (key === 'length') return object.length;
      if (typeof key === 'number') return object[key] ?? null;
      return typeof key === 'string' ? stringMethod(object, key) : null;
    }
    if (typeof object === 'number') return typeof key === 'string' ? numberMethod(object, key) : null;
    if (Array.isArray(object)) {
      if (key === 'length') return object.length;
      if (typeof key === 'number') return object[key] ?? null;
      return typeof key === 'string' ? this.arrayMethod(object, key) : null;
    }
    if (isPlain(object)) {
      const name = toText(key);
      return Object.hasOwn(object, name) ? object[name]! : null;
    }
    return null;
  }

  private arrayMethod(array: Value[], name: string): Val {
    const each = (args: Val[], what: string) => {
      const callback = fn(args[0] ?? null, what);
      return (item: Value, i: number) => {
        this.step();
        return callback.call([item, i]);
      };
    };
    const methods: Record<string, (args: Val[]) => Val> = {
      map: (args) => array.map((item, i) => toValue(each(args, 'map')(item, i))),
      filter: (args) => array.filter((item, i) => truthy(each(args, 'filter')(item, i))),
      find: (args) => array.find((item, i) => truthy(each(args, 'find')(item, i))) ?? null,
      findIndex: (args) => array.findIndex((item, i) => truthy(each(args, 'findIndex')(item, i))),
      some: (args) => array.some((item, i) => truthy(each(args, 'some')(item, i))),
      every: (args) => array.every((item, i) => truthy(each(args, 'every')(item, i))),
      includes: (args) => array.some((item) => deepEqual(item, args[0] ?? null)),
      indexOf: (args) => array.findIndex((item) => deepEqual(item, args[0] ?? null)),
      join: (args) => array.map((item) => (item === null ? '' : toText(item))).join(args[0] === undefined ? ',' : str(args[0], 'join')),
      slice: (args) => array.slice(optionalNumber(args[0], 'slice'), optionalNumber(args[1], 'slice')),
      concat: (args) => array.concat(...args.map((arg) => (Array.isArray(arg) ? arg : [toValue(arg)]))),
      reverse: () => [...array].reverse(),
      push: (args) => array.push(...args.map(toValue)),
      pop: () => array.pop() ?? null,
      at: (args) => array.at(num(args[0] ?? null, 'at')) ?? null,
    };
    return method(methods, name);
  }

  /** Evaluates `expr` for one item: `$_`, whose fields are names too. */
  run(expr: Expr, item: Value): Value {
    const scope = new Scope(this.env.scope, { value: item });
    scope.declare('$_', item, true);
    return toValue(this.evaluate(expr, scope));
  }
}

/** A method from a table, by its own name only: never one of the table's prototype ("constructor"). */
function method(methods: Record<string, (args: Val[]) => Val>, name: string): Callable | null {
  return Object.hasOwn(methods, name) ? new Callable(name, methods[name]!) : null;
}

function stringMethod(text: string, name: string): Val {
  const methods: Record<string, (args: Val[]) => Val> = {
    includes: (args) => text.includes(str(args[0] ?? null, 'includes')),
    startsWith: (args) => text.startsWith(str(args[0] ?? null, 'startsWith')),
    endsWith: (args) => text.endsWith(str(args[0] ?? null, 'endsWith')),
    indexOf: (args) => text.indexOf(str(args[0] ?? null, 'indexOf')),
    slice: (args) => text.slice(optionalNumber(args[0], 'slice'), optionalNumber(args[1], 'slice')),
    toLowerCase: () => text.toLowerCase(),
    toUpperCase: () => text.toUpperCase(),
    trim: () => text.trim(),
    split: (args) => text.split(str(args[0] ?? null, 'split')),
    replace: (args) => text.replace(str(args[0] ?? null, 'replace'), () => str(args[1] ?? null, 'replace')),
    replaceAll: (args) => text.replaceAll(str(args[0] ?? null, 'replaceAll'), () => str(args[1] ?? null, 'replaceAll')),
    at: (args) => text.at(num(args[0] ?? null, 'at')) ?? null,
  };
  return method(methods, name);
}

function numberMethod(n: number, name: string): Val {
  if (name === 'toFixed') {
    return new Callable(name, (args) => {
      const digits = optionalNumber(args[0], 'toFixed') ?? 0;
      if (!Number.isInteger(digits) || digits < 0 || digits > 20) throw new ExprError('toFixed needs a whole number from 0 to 20');
      return n.toFixed(digits);
    });
  }
  return null;
}

function namespace(name: string, members: Record<string, Val>): Namespace {
  return new Namespace(name, new Map(Object.entries(members)));
}

function makeGlobals(now: () => number): Map<string, Val> {
  const math = (name: string, f: (...n: number[]) => number) =>
    new Callable(name, (args) => finite(f(...args.map((arg) => num(arg, `Math.${name}`)))));
  return new Map<string, Val>([
    ['like', new Callable('like', (args) => like(toText(args[0] ?? null), str(args[1] ?? null, 'like')))],
    ['now', new Callable('now', () => now())],
    ['date', new Callable('date', (args) => formatDate(num(args[0] ?? null, 'date')))],
    ['Number', new Callable('Number', (args) => toNumber(args[0] ?? null))],
    ['String', new Callable('String', (args) => toText(args[0] ?? null))],
    ['Boolean', new Callable('Boolean', (args) => truthy(args[0] ?? null))],
    [
      'Math',
      namespace('Math', {
        PI: Math.PI,
        abs: math('abs', Math.abs),
        ceil: math('ceil', Math.ceil),
        floor: math('floor', Math.floor),
        round: math('round', Math.round),
        trunc: math('trunc', Math.trunc),
        sign: math('sign', Math.sign),
        sqrt: math('sqrt', Math.sqrt),
        pow: math('pow', Math.pow),
        min: math('min', Math.min),
        max: math('max', Math.max),
      }),
    ],
    [
      'JSON',
      namespace('JSON', {
        stringify: new Callable('stringify', (args) => JSON.stringify(toValue(args[0] ?? null))),
        parse: new Callable('parse', (args) => {
          try {
            return JSON.parse(str(args[0] ?? null, 'JSON.parse')) as Value;
          } catch (e) {
            throw new ExprError(`JSON.parse: ${(e as Error).message}`);
          }
        }),
      }),
    ],
    [
      'Object',
      namespace('Object', {
        keys: new Callable('keys', (args) => (isPlain(args[0]) ? Object.keys(args[0]) : [])),
        values: new Callable('values', (args) => (isPlain(args[0]) ? Object.values(args[0]) : [])),
        entries: new Callable('entries', (args) => (isPlain(args[0]) ? Object.entries(args[0]) : [])),
      }),
    ],
    ['Array', namespace('Array', { isArray: new Callable('isArray', (args) => Array.isArray(args[0])) })],
  ]);
}

/** An expression as words for a message: the name it calls, roughly. */
function describe(expr: Expr): string {
  if (expr.k === 'name') return expr.name;
  if (expr.k === 'lit') return JSON.stringify(expr.value);
  if (expr.k === 'member' && expr.key.k === 'lit') return `${describe(expr.object)}.${toText(expr.key.value)}`;
  return 'That';
}

/**
 * A parsed expression as a function of the item at hand (`$_`, and where bare names find
 * fields), to be called once for each. Throws ExprError for what it cannot do.
 */
export function compileExpression(expr: Expr, env: EvalEnv = {}): (item?: Value) => Value {
  const evaluator = new Evaluator(env);
  return (item = null) => evaluator.run(expr, item);
}

/** Evaluates an expression once. */
export function evaluate(source: string, item: Value = null, env: EvalEnv = {}): Value {
  return compileExpression(parseExpression(source), env)(item);
}

/**
 * The expression of a `{ ... }` block token (braces and all), parsed: the braces are taken
 * off and what is inside must be one expression.
 */
export function parseBlock(text: string): Expr {
  if (!text.startsWith('{')) throw new ExprError('A block begins with {');
  if (!text.endsWith('}') || text.length < 2) throw new ExprError('Missing "}" at the end of the block');
  const inner = text.slice(1, -1);
  if (inner.trim() === '') throw new ExprError('The block is empty');
  return parseExpression(inner);
}

/** The names of the globals, `print` included: a statement that begins with one is code. */
export const GLOBAL_NAMES: ReadonlySet<string> = new Set([...makeGlobals(Date.now).keys(), 'print']);
