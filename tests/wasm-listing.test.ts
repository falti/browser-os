import { describe, expect, it } from 'vitest';
import { PROGRAMS as SEEDED } from '../src/seed-programs.generated';
import { isWasm, lineAt, listModule, MEMORY, NUMERIC, type ListingLine } from '../src/wasm/listing';
import { PROGRAMS as FIXTURES } from './fixtures/wasm.generated';

const fromHex = (hex: string) => new Uint8Array((hex.replace(/\s+/g, '').match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add) */
const ADD = '0061736d01000000' + '0107016002' + '7f7f017f' + '03020100' + '070701036164640000' + '0a09010700200020016a0b';

const HEADER = '0061736d01000000';
/** A module with one function without parameters whose body is these instructions. */
const withBody = (body: string) => {
  const code = fromHex(`00${body}0b`);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return fromHex(`${HEADER}0104016000000302010 00a${hex(code.length + 2)}01${hex(code.length)}`.replace(/ /g, '') + `00${body}0b`);
};
const codeOf = (body: string) =>
  listModule(withBody(body))!
    .filter((line) => line.kind === 'code' || line.kind === 'error')
    .map((line) => '  '.repeat(line.depth - 2) + line.text);

/** Every byte of the file belongs to exactly one line. */
function expectWhole(lines: ListingLine[], length: number) {
  let at = 0;
  // One comparison at the end: this is called for thousands of listings.
  let gaps = 0;
  for (const line of lines) {
    if (line.offset !== at || line.length <= 0) gaps++;
    at += line.length;
  }
  expect({ gaps, covered: at }).toEqual({ gaps: 0, covered: length });
}

describe('the WebAssembly listing', () => {
  it('knows a module by its first four bytes', () => {
    expect(isWasm(fromHex(ADD))).toBe(true);
    expect(isWasm(fromHex('0061736e'))).toBe(false);
    expect(isWasm(fromHex('0061'))).toBe(false);
    expect(listModule(new TextEncoder().encode('Hello'))).toBeNull();
    expect(listModule(new Uint8Array())).toBeNull();
  });

  it('lists a small module line by line', () => {
    const lines = listModule(fromHex(ADD))!;
    expect(lines.map((line) => `${line.offset}+${line.length} ${'  '.repeat(line.depth)}${line.text}`)).toEqual([
      '0+4 magic "\\0asm": a WebAssembly module',
      '4+4 version 1',
      '8+3 type section: 1 type, 7 bytes',
      '11+6   type 0: func (param i32 i32) (result i32)',
      '17+3 function section: 1 function, 2 bytes',
      '20+1   func 0: type 0 (param i32 i32) (result i32)',
      '21+3 export section: 1 export, 7 bytes',
      '24+6   export "add" (func 0)',
      '30+3 code section: 1 function, 9 bytes',
      '33+2   func 0 "add" (param i32 i32) (result i32), 7 bytes',
      '35+2     local.get 0',
      '37+2     local.get 1',
      '39+1     i32.add',
      '40+1     end',
    ]);
    expectWhole(lines, 41);
  });

  it('finds the line of a byte', () => {
    const lines = listModule(fromHex(ADD))!;
    expect(lines[lineAt(lines, 0)]!.text).toMatch(/^magic/);
    expect(lines[lineAt(lines, 36)]!.text).toBe('local.get 0');
    expect(lines[lineAt(lines, 40)]!.text).toBe('end');
    expect(lineAt(lines, 41)).toBe(-1);
    expect(lineAt([], 0)).toBe(-1);
  });

  it('has a name for every instruction of its tables', () => {
    expect(NUMERIC).toHaveLength(0xc4 - 0x45 + 1);
    expect(NUMERIC[0x6a - 0x45]).toBe('i32.add');
    expect(NUMERIC[0xa7 - 0x45]).toBe('i32.wrap_i64');
    expect(NUMERIC[0xbf - 0x45]).toBe('f64.reinterpret_i64');
    expect(NUMERIC[0xc4 - 0x45]).toBe('i64.extend32_s');
    expect(MEMORY).toHaveLength(0x3e - 0x28 + 1);
    expect(MEMORY[0x36 - 0x28]).toBe('i32.store');
    expect(MEMORY[0x3e - 0x28]).toBe('i64.store32');
  });

  it('indents what stands in blocks', () => {
    // block (result i32)  i32.const 1  if  nop  else  br 1  end  i32.const -1  end  drop
    expect(codeOf('027f 4101 0440 01 05 0c01 0b 417f 0b 1a')).toEqual([
      'block (result i32)',
      '  i32.const 1',
      '  if',
      '    nop',
      '  else',
      '    br 1',
      '  end',
      '  i32.const -1',
      'end',
      'drop',
      'end',
    ]);
  });

  it('reads the operands of instructions', () => {
    expect(codeOf('41c0bb78 1a')[0]).toBe('i32.const -123456');
    expect(codeOf('42808080807c 1a')[0]).toBe('i64.const -1073741824');
    expect(codeOf('430000c03f 1a')[0]).toBe('f32.const 1.5');
    expect(codeOf('44000000000000f0bf 1a')[0]).toBe('f64.const -1');
    expect(codeOf('4100 280208 1a')[1]).toBe('i32.load offset=8');
    expect(codeOf('4100 2d0000 1a')[1]).toBe('i32.load8_u');
    expect(codeOf('4100 290000 1a')[1]).toBe('i64.load align=1');
    expect(codeOf('4100 0e020001 02')[1]).toBe('br_table 0 1 2');
    expect(codeOf('4100 4100 4100 fc0a0000')[3]).toBe('memory.copy');
    expect(codeOf('4100 fc00 1a')[1]).toBe('i32.trunc_sat_f32_s');
    expect(codeOf('1000')[0]).toBe('call 0');
    expect(codeOf('4100 11000 0'.replace(/ (?=0$)/, ''))[1]).toBe('call_indirect (type 0)');
  });

  it('goes on behind what it cannot read', () => {
    // Two functions; the first holds a byte that is no instruction.
    const module = fromHex(`${HEADER}010401600000 03030200 00 0a0b02 0400 01 ff 0b 0200 0b`.replace(/ /g, '').replace('030302000 0', '0303020000'));
    const lines = listModule(module)!;
    expectWhole(lines, module.length);
    const text = lines.map((line) => line.text);
    expect(text).toContain('nop');
    expect(text).toContain('Not understood: 0xFF is not an instruction known here');
    expect(text.filter((line) => /^func \d, /.test(line))).toEqual(['func 0, 4 bytes', 'func 1, 2 bytes']);
    expect(lines[lines.length - 1]!.text).toBe('end');
  });

  it('says so when a section is longer than the file', () => {
    const lines = listModule(fromHex(ADD).slice(0, 38))!;
    expectWhole(lines, 38);
    expect(lines.find((line) => line.kind === 'section' && /^code/.test(line.text))!.text).toMatch(/more than the file has$/);
    expect(lines[lines.length - 1]!.text).toMatch(/it ends too early/);
  });

  it('lists the programs of the system without a line it could not read', () => {
    const programs = { ...SEEDED, ...FIXTURES };
    expect(Object.keys(programs).length).toBeGreaterThan(1);
    for (const [name, base64] of Object.entries(programs)) {
      const bytes = fromBase64(base64);
      const lines = listModule(bytes)!;
      expectWhole(lines, bytes.length);
      expect(lines.filter((line) => line.kind === 'error').map((line) => `${name}: ${line.text}`)).toEqual([]);
      expect(lines.some((line) => /^export "_start" \(func \d+\)$/.test(line.text))).toBe(true);
      expect(lines.some((line) => /^call \d+ {2};; /.test(line.text))).toBe(true);
    }
  });

  it('never fails on a broken module, and still accounts for every byte', () => {
    const whole = fromBase64(Object.values(SEEDED)[0]!);
    for (let length = 4; length < whole.length; length += 7) expectWhole(listModule(whole.slice(0, length))!, length);
    // Any byte may be wrong.
    let seed = 1;
    const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let round = 0; round < 300; round++) {
      const broken = whole.slice();
      for (let i = 0; i < 3; i++) broken[8 + (random() % (broken.length - 8))] = random() & 0xff;
      expectWhole(listModule(broken)!, broken.length);
    }
  });
});
