/**
 * A WebAssembly module read as a listing: its sections, their entries and the instructions of
 * its functions, each line with the bytes it stands for. DOM-free, and it depends on nothing.
 *
 * The lines follow one another without a gap from the first byte of the file to the last, so
 * every byte belongs to exactly one line. What cannot be read becomes an `error` line that
 * covers the rest of its function or section; the listing goes on behind it, because every
 * section and every function body says how long it is.
 */

export type ListingKind = 'header' | 'section' | 'entry' | 'code' | 'error';

export interface ListingLine {
  /** The first byte the line stands for. */
  offset: number;
  /** How many bytes it stands for; never 0. */
  length: number;
  kind: ListingKind;
  /** How far the line is indented. */
  depth: number;
  text: string;
}

/** True when the bytes begin as a WebAssembly module does ("\0asm"). */
export const isWasm = (bytes: Uint8Array) =>
  bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;

/** The index of the line that holds the byte at `offset`, or -1. */
export function lineAt(lines: readonly ListingLine[], offset: number): number {
  let low = 0;
  let high = lines.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const line = lines[middle]!;
    if (offset < line.offset) high = middle - 1;
    else if (offset >= line.offset + line.length) low = middle + 1;
    else return middle;
  }
  return -1;
}

class DecodeError extends Error {}

const utf8 = new TextDecoder();

/** A name out of the file, fit to be shown: no control characters, not endless. */
const clean = (text: string) => {
  const plain = text.replace(/[\u0000-\u001f\u007f-\u009f"]/g, '.');
  return plain.length > 60 ? `${plain.slice(0, 60)}...` : plain;
};

class Reader {
  pos = 0;
  /** Reading stops here: the end of the file, or of the section or function being read. */
  limit: number;

  constructor(readonly bytes: Uint8Array) {
    this.limit = bytes.length;
  }

  byte(): number {
    if (this.pos >= this.limit) throw new DecodeError('it ends too early');
    return this.bytes[this.pos++]!;
  }

  /** An unsigned number of up to 32 bits (LEB128). */
  u32(): number {
    let result = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = this.byte();
      result += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) {
        if (result > 0xffffffff) break;
        return result;
      }
    }
    throw new DecodeError('a number is too long');
  }

  /** A signed number of up to `bits` bits (LEB128). */
  signed(bits: number): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < Math.ceil(bits / 7); i++) {
      const byte = this.byte();
      result |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if (!(byte & 0x80)) return byte & 0x40 ? result - (1n << shift) : result;
    }
    throw new DecodeError('a number is too long');
  }

  /** An unsigned number of up to 64 bits (LEB128). */
  u64(): bigint {
    let result = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.byte();
      result |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return result;
    }
    throw new DecodeError('a number is too long');
  }

  take(count: number): Uint8Array {
    if (count > this.limit - this.pos) throw new DecodeError('it ends too early');
    this.pos += count;
    return this.bytes.subarray(this.pos - count, this.pos);
  }

  name(): string {
    return clean(utf8.decode(this.take(this.u32())));
  }

  float(size: 4 | 8): string {
    const raw = this.take(size);
    const view = new DataView(raw.buffer, raw.byteOffset, size);
    const value = size === 4 ? view.getFloat32(0, true) : view.getFloat64(0, true);
    if (Number.isNaN(value)) return 'nan';
    if (!Number.isFinite(value)) return value < 0 ? '-inf' : 'inf';
    return Object.is(value, -0) ? '-0' : String(value);
  }
}

const VALUE_TYPES: Record<number, string> = {
  0x7f: 'i32',
  0x7e: 'i64',
  0x7d: 'f32',
  0x7c: 'f64',
  0x7b: 'v128',
  0x70: 'funcref',
  0x6f: 'externref',
};

function valueType(r: Reader): string {
  const byte = r.byte();
  const type = VALUE_TYPES[byte];
  if (!type) throw new DecodeError(`${hex(byte)} is not a type`);
  return type;
}

const hex = (byte: number) => `0x${byte.toString(16).toUpperCase().padStart(2, '0')}`;

const words = (text: string) => text.trim().split(/\s+/);

/** Instructions without operands, by opcode. */
const PLAIN: Record<number, string> = {
  0x00: 'unreachable',
  0x01: 'nop',
  0x0f: 'return',
  0x1a: 'drop',
  0x1b: 'select',
  0xd1: 'ref.is_null',
};

const each = (type: string, names: string) => words(names).map((name) => `${type}.${name}`);
const INT_COMPARE = 'eqz eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u';
const FLOAT_COMPARE = 'eq ne lt gt le ge';
const INT_MATH = 'clz ctz popcnt add sub mul div_s div_u rem_s rem_u and or xor shl shr_s shr_u rotl rotr';
const FLOAT_MATH = 'abs neg ceil floor trunc nearest sqrt add sub mul div min max copysign';

/** The instructions from 0x45 to 0xC4 in their order: comparisons, arithmetic, conversions. */
export const NUMERIC: readonly string[] = [
  ...each('i32', INT_COMPARE),
  ...each('i64', INT_COMPARE),
  ...each('f32', FLOAT_COMPARE),
  ...each('f64', FLOAT_COMPARE),
  ...each('i32', INT_MATH),
  ...each('i64', INT_MATH),
  ...each('f32', FLOAT_MATH),
  ...each('f64', FLOAT_MATH),
  ...each('i32', 'wrap_i64 trunc_f32_s trunc_f32_u trunc_f64_s trunc_f64_u'),
  ...each('i64', 'extend_i32_s extend_i32_u trunc_f32_s trunc_f32_u trunc_f64_s trunc_f64_u'),
  ...each('f32', 'convert_i32_s convert_i32_u convert_i64_s convert_i64_u demote_f64'),
  ...each('f64', 'convert_i32_s convert_i32_u convert_i64_s convert_i64_u promote_f32'),
  'i32.reinterpret_f32',
  'i64.reinterpret_f64',
  'f32.reinterpret_i32',
  'f64.reinterpret_i64',
  ...each('i32', 'extend8_s extend16_s'),
  ...each('i64', 'extend8_s extend16_s extend32_s'),
];

/** The instructions from 0x28 to 0x3E: reading and writing memory. */
export const MEMORY: readonly string[] = [
  ...words('i32.load i64.load f32.load f64.load'),
  ...each('i32', 'load8_s load8_u load16_s load16_u'),
  ...each('i64', 'load8_s load8_u load16_s load16_u load32_s load32_u'),
  ...words('i32.store i64.store f32.store f64.store'),
  ...each('i32', 'store8 store16'),
  ...each('i64', 'store8 store16 store32'),
];

const VARIABLES: Record<number, string> = {
  0x20: 'local.get',
  0x21: 'local.set',
  0x22: 'local.tee',
  0x23: 'global.get',
  0x24: 'global.set',
  0x25: 'table.get',
  0x26: 'table.set',
};

const SATURATING = [
  ...each('i32', 'trunc_sat_f32_s trunc_sat_f32_u trunc_sat_f64_s trunc_sat_f64_u'),
  ...each('i64', 'trunc_sat_f32_s trunc_sat_f32_u trunc_sat_f64_s trunc_sat_f64_u'),
];

/** The instructions behind 0xFC from 8 on, with the number of indices each takes. */
const BULK: readonly (readonly [string, number])[] = [
  ['memory.init', 2],
  ['data.drop', 1],
  ['memory.copy', 2],
  ['memory.fill', 1],
  ['table.init', 2],
  ['elem.drop', 1],
  ['table.copy', 2],
  ['table.grow', 1],
  ['table.size', 1],
  ['table.fill', 1],
];

/** The bytes an access of this kind is aligned to when nothing else is said. */
function naturalAlign(name: string): number {
  const bits = /(8|16|32)(_[su])?$/.exec(name)?.[1];
  if (bits) return Number(bits) / 8;
  return name.startsWith('i32') || name.startsWith('f32') ? 4 : 8;
}

function blockType(r: Reader): string {
  const byte = r.pos < r.limit ? r.bytes[r.pos] : undefined;
  if (byte === 0x40) {
    r.pos++;
    return '';
  }
  if (byte !== undefined && VALUE_TYPES[byte]) {
    r.pos++;
    return ` (result ${VALUE_TYPES[byte]})`;
  }
  const index = r.signed(33);
  if (index < 0n) throw new DecodeError('a block has an unknown type');
  return ` (type ${index})`;
}

type Nest = '' | 'open' | 'else' | 'close';

/** One instruction: its text, and what it does to the nesting. */
function instruction(r: Reader, functionName: (index: number) => string | undefined): { text: string; nest: Nest } {
  const op = r.byte();
  const plain = (text: string, nest: Nest = '') => ({ text, nest });
  if (PLAIN[op]) return plain(PLAIN[op]);
  if (op >= 0x45 && op <= 0xc4) return plain(NUMERIC[op - 0x45]!);
  if (VARIABLES[op]) return plain(`${VARIABLES[op]} ${r.u32()}`);
  if (op >= 0x28 && op <= 0x3e) {
    const name = MEMORY[op - 0x28]!;
    let align = r.u32();
    // The sixth bit of the alignment says that the number of a memory follows.
    const memory = align & 0x40 ? ` (memory ${r.u32()})` : '';
    align &= ~0x40;
    if (align > 31) throw new DecodeError('an alignment is too large');
    const offset = r.u32();
    const size = 2 ** align;
    return plain(`${name}${memory}${offset ? ` offset=${offset}` : ''}${size === naturalAlign(name) ? '' : ` align=${size}`}`);
  }
  switch (op) {
    case 0x02:
      return plain(`block${blockType(r)}`, 'open');
    case 0x03:
      return plain(`loop${blockType(r)}`, 'open');
    case 0x04:
      return plain(`if${blockType(r)}`, 'open');
    case 0x05:
      return plain('else', 'else');
    case 0x0b:
      return plain('end', 'close');
    case 0x0c:
      return plain(`br ${r.u32()}`);
    case 0x0d:
      return plain(`br_if ${r.u32()}`);
    case 0x0e: {
      const labels: number[] = [];
      for (let count = r.u32() + 1; count > 0; count--) labels.push(r.u32());
      return plain(`br_table ${labels.join(' ')}`);
    }
    case 0x10:
    case 0x12: {
      const index = r.u32();
      const name = functionName(index);
      return plain(`${op === 0x10 ? 'call' : 'return_call'} ${index}${name === undefined ? '' : `  ;; ${name}`}`);
    }
    case 0x11:
    case 0x13: {
      const type = r.u32();
      const table = r.u32();
      return plain(`${op === 0x11 ? 'call_indirect' : 'return_call_indirect'}${table ? ` ${table}` : ''} (type ${type})`);
    }
    case 0x1c: {
      const types: string[] = [];
      for (let count = r.u32(); count > 0; count--) types.push(valueType(r));
      return plain(`select (result ${types.join(' ')})`);
    }
    case 0x3f:
    case 0x40: {
      const memory = r.u32();
      return plain(`${op === 0x3f ? 'memory.size' : 'memory.grow'}${memory ? ` ${memory}` : ''}`);
    }
    case 0x41:
      return plain(`i32.const ${r.signed(32)}`);
    case 0x42:
      return plain(`i64.const ${r.signed(64)}`);
    case 0x43:
      return plain(`f32.const ${r.float(4)}`);
    case 0x44:
      return plain(`f64.const ${r.float(8)}`);
    case 0xd0: {
      const type = r.byte();
      if (type !== 0x70 && type !== 0x6f) throw new DecodeError(`${hex(type)} is not a reference type`);
      return plain(`ref.null ${type === 0x70 ? 'func' : 'extern'}`);
    }
    case 0xd2:
      return plain(`ref.func ${r.u32()}`);
    case 0xfc: {
      const sub = r.u32();
      if (sub < 8) return plain(SATURATING[sub]!);
      const bulk = BULK[sub - 8];
      if (!bulk) throw new DecodeError(`0xFC ${sub} is not an instruction known here`);
      const indices: number[] = [];
      for (let count = bulk[1]; count > 0; count--) indices.push(r.u32());
      // The number of the memory is 0 in nearly every program, and then it is left out.
      const memory = bulk[0].startsWith('memory.');
      const shown = bulk[0] === 'memory.init' ? indices.slice(0, indices[1] ? 2 : 1) : memory && !indices.some(Boolean) ? [] : indices;
      return plain([bulk[0], ...shown].join(' '));
    }
    case 0xfd:
      throw new DecodeError('vector instructions (0xFD) are not read here');
    case 0xfe:
      throw new DecodeError('instructions for threads (0xFE) are not read here');
    default:
      throw new DecodeError(`${hex(op)} is not an instruction known here`);
  }
}

const KINDS = ['func', 'table', 'memory', 'global', 'tag'];

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const bytesOf = (n: number) => count(n, 'byte');

/** What one reading of the module learned that a second one can use. */
interface Names {
  functions: Map<number, string>;
  /** True when the module names its functions in a "name" section, which comes last. */
  late: boolean;
}

/**
 * The listing of a module, or null when the bytes are not one at all (no "\0asm" in front).
 * A module that begins right and goes wrong has a listing with `error` lines.
 */
export function listModule(bytes: Uint8Array): ListingLine[] | null {
  if (!isWasm(bytes)) return null;
  const first = read(bytes, { functions: new Map(), late: false });
  // The names of the functions stand behind the code that calls them, so they need a second go.
  return first.names.late ? read(bytes, first.names).lines : first.lines;
}

function read(bytes: Uint8Array, known: Names): { lines: ListingLine[]; names: Names } {
  const r = new Reader(bytes);
  const lines: ListingLine[] = [];
  const names: Names = { functions: new Map(), late: false };
  /** Everything before this place has its line. */
  let done = 0;

  /** A line for the bytes read since the last one. */
  const out = (kind: ListingKind, depth: number, text: string) => {
    if (r.pos === done) return;
    lines.push({ offset: done, length: r.pos - done, kind, depth, text });
    done = r.pos;
  };

  /**
   * Reads a part that ends at `end`. If it cannot be read, or is not used up, what is left of
   * it becomes one line that says why, and reading goes on behind it.
   */
  const part = (end: number, depth: number, body: () => void) => {
    const outer = r.limit;
    r.limit = Math.min(end, outer);
    try {
      body();
      if (r.pos < r.limit) throw new DecodeError(`${bytesOf(r.limit - r.pos)} more than expected`);
    } catch (e) {
      if (!(e instanceof DecodeError)) throw e;
      r.pos = r.limit;
      if (r.pos > done) out('error', depth, `Not understood: ${e.message}`);
      else if (lines.length > 0) lines[lines.length - 1]!.text += `  (${e.message})`;
    }
    r.limit = outer;
  };

  const types: string[] = [];
  /** The type of each function, imported ones first. */
  const functionTypes: number[] = [];
  let globals = 0;
  let tables = 0;
  let memories = 0;
  let tags = 0;

  const nameOf = (index: number) => known.functions.get(index) ?? names.functions.get(index);
  const quoted = (index: number) => {
    const name = nameOf(index);
    return name === undefined ? '' : ` "${name}"`;
  };
  const signature = (type: number | undefined) => (type === undefined ? '' : (types[type] ?? `(type ${type})`));

  /** Instructions up to the `end` that closes them. */
  const code = (depth: number) => {
    let nesting = 0;
    for (;;) {
      const { text, nest } = instruction(r, nameOf);
      if (nest === 'close' || nest === 'else') nesting--;
      out('code', depth + Math.max(nesting, 0), text);
      if (nesting < 0) return;
      if (nest === 'open' || nest === 'else') nesting++;
    }
  };

  const limits = (): string => {
    const flags = r.byte();
    if (flags > 7) throw new DecodeError(`${hex(flags)} are not the flags of a size`);
    const wide = flags & 4;
    const number = () => (wide ? r.u64() : r.u32());
    const least = number();
    return `${wide ? 'i64 ' : ''}${least}${flags & 1 ? ` ${number()}` : ''}${flags & 2 ? ' shared' : ''}`;
  };

  const referenceType = (): string => {
    const type = valueType(r);
    if (type !== 'funcref' && type !== 'externref') throw new DecodeError(`${type} is not a reference type`);
    return type;
  };

  const globalType = (): string => {
    const type = valueType(r);
    const mutable = r.byte();
    if (mutable > 1) throw new DecodeError(`${hex(mutable)} does not say whether a global may change`);
    return mutable ? `(mut ${type})` : type;
  };

  const list = (read: () => string): string[] => {
    const items: string[] = [];
    for (let n = r.u32(); n > 0; n--) items.push(read());
    return items;
  };

  /** A list of numbers, shortened when it is long. */
  const indices = (): string => {
    const all = list(() => String(r.u32()));
    return all.length > 16 ? `${all.slice(0, 16).join(' ')} ... (${all.length})` : all.join(' ');
  };

  const sectionBody: Record<number, (head: (text: string) => void) => void> = {
    // custom
    0: (head) => {
      const name = r.name();
      head(`custom section "${name}"`);
      if (name !== 'name') {
        r.pos = r.limit;
        out('entry', 1, bytesOf(r.pos - done));
        return;
      }
      while (r.pos < r.limit) {
        const id = r.byte();
        const size = r.u32();
        part(r.pos + size, 1, () => {
          if (id === 0) out('entry', 1, `module "${r.name()}"`);
          else if (id === 1) {
            const n = r.u32();
            out('entry', 1, `names of ${count(n, 'function')}`);
            for (let i = 0; i < n; i++) {
              const index = r.u32();
              const name = r.name();
              names.functions.set(index, name);
              names.late = true;
              out('entry', 2, `func ${index} "${name}"`);
            }
          } else {
            r.pos = r.limit;
            out('entry', 1, `${id === 2 ? 'names of locals' : `names of kind ${id}`}, ${bytesOf(r.pos - done)}`);
          }
        });
      }
    },
    // type
    1: (head) => {
      const n = r.u32();
      head(`type section: ${count(n, 'type')}`);
      for (let i = 0; i < n; i++) {
        const form = r.byte();
        if (form !== 0x60) throw new DecodeError(`${hex(form)} is not the type of a function`);
        const params = list(() => valueType(r));
        const results = list(() => valueType(r));
        const text = [params.length ? `(param ${params.join(' ')})` : '', results.length ? `(result ${results.join(' ')})` : ''].filter(Boolean).join(' ');
        types.push(text || '()');
        out('entry', 1, `type ${i}: func ${text || '()'}`);
      }
    },
    // import
    2: (head) => {
      const n = r.u32();
      head(`import section: ${count(n, 'import')}`);
      for (let i = 0; i < n; i++) {
        const module = r.name();
        const field = r.name();
        const kind = r.byte();
        let what: string;
        if (kind === 0) {
          const type = r.u32();
          if (!names.functions.has(functionTypes.length)) names.functions.set(functionTypes.length, field);
          what = `func ${functionTypes.length} ${signature(type)}`;
          functionTypes.push(type);
        } else if (kind === 1) what = `table ${tables++} ${referenceType()} ${limits()}`;
        else if (kind === 2) what = `memory ${memories++} ${limits()}`;
        else if (kind === 3) what = `global ${globals++} ${globalType()}`;
        else if (kind === 4) {
          r.byte();
          what = `tag ${tags++} (type ${r.u32()})`;
        } else throw new DecodeError(`${hex(kind)} is not a kind of import`);
        out('entry', 1, `import "${module}" "${field}" (${what})`);
      }
    },
    // function
    3: (head) => {
      const n = r.u32();
      head(`function section: ${count(n, 'function')}`);
      for (let i = 0; i < n; i++) {
        const type = r.u32();
        out('entry', 1, `func ${functionTypes.length}: type ${type} ${signature(type)}`);
        functionTypes.push(type);
      }
    },
    // table
    4: (head) => {
      const n = r.u32();
      head(`table section: ${count(n, 'table')}`);
      for (let i = 0; i < n; i++) {
        const type = referenceType();
        out('entry', 1, `table ${tables++}: ${limits()} ${type}`);
      }
    },
    // memory
    5: (head) => {
      const n = r.u32();
      head(`memory section: ${count(n, 'memory', 'memories')}`);
      for (let i = 0; i < n; i++) out('entry', 1, `memory ${memories++}: ${limits()} (pages of 64K)`);
    },
    // global
    6: (head) => {
      const n = r.u32();
      head(`global section: ${count(n, 'global')}`);
      for (let i = 0; i < n; i++) {
        out('entry', 1, `global ${globals++}: ${globalType()}`);
        code(2);
      }
    },
    // export
    7: (head) => {
      const n = r.u32();
      head(`export section: ${count(n, 'export')}`);
      for (let i = 0; i < n; i++) {
        const name = r.name();
        const kind = r.byte();
        if (kind >= KINDS.length) throw new DecodeError(`${hex(kind)} is not a kind of export`);
        const index = r.u32();
        if (kind === 0) names.functions.set(index, name);
        out('entry', 1, `export "${name}" (${KINDS[kind]} ${index})`);
      }
    },
    // start
    8: (head) => {
      head('start section');
      const index = r.u32();
      out('entry', 1, `start func ${index}${quoted(index)}`);
    },
    // element
    9: (head) => {
      const n = r.u32();
      head(`element section: ${count(n, 'segment')}`);
      for (let i = 0; i < n; i++) {
        const flags = r.u32();
        if (flags > 7) throw new DecodeError(`${flags} is not a kind of element segment`);
        // Bit 0: passive or declared, bit 1: a table is named or it is declared, bit 2: expressions.
        const active = !(flags & 1);
        const table = active && flags & 2 ? ` table ${r.u32()}` : '';
        out('entry', 1, `elem ${i}:${active ? `${table} at` : flags & 2 ? ' declared' : ' passive'}`);
        if (active) code(2);
        if (flags & 4) {
          const type = flags & 3 ? referenceType() : 'funcref';
          const items = r.u32();
          out('entry', 2, `${count(items, 'item')} of ${type}`);
          for (let item = 0; item < items; item++) code(3);
        } else {
          if (flags & 3 && r.byte() !== 0) throw new DecodeError('an element segment holds something else than functions');
          out('entry', 2, `func ${indices()}`);
        }
      }
    },
    // code
    10: (head) => {
      const n = r.u32();
      head(`code section: ${count(n, 'function')}`);
      const imported = functionTypes.length - n;
      for (let i = 0; i < n; i++) {
        const size = r.u32();
        const index = Math.max(imported, 0) + i;
        part(r.pos + size, 2, () => {
          const locals: string[] = [];
          for (let groups = r.u32(); groups > 0; groups--) {
            const many = r.u32();
            locals.push(`${many} ${valueType(r)}`);
          }
          const type = imported >= 0 ? signature(functionTypes[index]) : '';
          out('entry', 1, `func ${index}${quoted(index)}${type && type !== '()' ? ` ${type}` : ''}, ${bytesOf(size)}${locals.length ? `, locals: ${locals.join(', ')}` : ''}`);
          code(2);
        });
      }
    },
    // data
    11: (head) => {
      const n = r.u32();
      head(`data section: ${count(n, 'segment')}`);
      for (let i = 0; i < n; i++) {
        const flags = r.u32();
        if (flags > 2) throw new DecodeError(`${flags} is not a kind of data segment`);
        const memory = flags === 2 ? ` memory ${r.u32()}` : '';
        out('entry', 1, `data ${i}:${flags === 1 ? ' passive' : `${memory} at`}`);
        if (flags !== 1) code(2);
        const content = r.take(r.u32());
        let text = '';
        for (const byte of content.subarray(0, 48)) text += byte >= 0x20 && byte <= 0x7e && byte !== 0x22 ? String.fromCharCode(byte) : '.';
        out('entry', 2, `${bytesOf(content.length)} "${text}"${content.length > 48 ? '...' : ''}`);
      }
    },
    // data count
    12: (head) => {
      head('data count section');
      out('entry', 1, count(r.u32(), 'data segment'));
    },
    // tag
    13: (head) => {
      const n = r.u32();
      head(`tag section: ${count(n, 'tag')}`);
      for (let i = 0; i < n; i++) {
        r.byte();
        out('entry', 1, `tag ${tags++} (type ${r.u32()})`);
      }
    },
  };

  r.pos = 4;
  out('header', 0, 'magic "\\0asm": a WebAssembly module');
  part(bytes.length, 0, () => {
    const version = r.take(4);
    out('header', 0, `version ${version[0]! + version[1]! * 0x100 + version[2]! * 0x10000 + version[3]! * 0x1000000}`);
    while (r.pos < bytes.length) {
      const id = r.byte();
      const size = r.u32();
      const end = r.pos + size;
      const tail = `, ${bytesOf(size)}${end > bytes.length ? ', more than the file has' : ''}`;
      part(end, 1, () => {
        const body = sectionBody[id];
        if (!body) throw new DecodeError(`${id} is not a section known here`);
        body((text) => out('section', 0, text + tail));
      });
    }
  });

  return { lines, names };
}
