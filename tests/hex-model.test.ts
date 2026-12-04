import { describe, expect, it } from 'vitest';
import { byteChar, describeCursor, HexBuffer, hexByte, hexOffset } from '../src/ui/hex-model';

const of = (...bytes: number[]) => new HexBuffer(new Uint8Array(bytes));
const list = (buffer: HexBuffer) => [...buffer.bytes()];
const typed = (buffer: HexBuffer, keys: string) => [...keys].map((key) => buffer.type(key));

describe('how bytes are written', () => {
  it('shows numbers in upper case with leading zeros', () => {
    expect(hexByte(0)).toBe('00');
    expect(hexByte(0xab)).toBe('AB');
    expect(hexOffset(0x1f0)).toBe('000001F0');
  });

  it('shows a dot for what is not a printable ASCII character', () => {
    expect([0x00, 0x1f, 0x20, 0x41, 0x7e, 0x7f, 0xff].map(byteChar).join('')).toBe('.. A~..');
  });
});

describe('HexBuffer', () => {
  it('does not share its bytes with whoever made it', () => {
    const source = new Uint8Array([1, 2]);
    const buffer = new HexBuffer(source);
    typed(buffer, 'ff');
    expect([...source]).toEqual([1, 2]);
    const out = buffer.bytes();
    out[1] = 9;
    expect(list(buffer)).toEqual([0xff, 2]);
  });

  it('overwrites a byte with two digits and moves on', () => {
    const buffer = of(0x12, 0x34);
    expect(typed(buffer, '7')).toEqual([true]);
    expect(list(buffer)).toEqual([0x72, 0x34]); // one keystroke, one digit
    expect(buffer.midByte).toBe(true);
    expect(buffer.cursor).toBe(0);
    typed(buffer, 'F');
    expect(list(buffer)).toEqual([0x7f, 0x34]);
    expect(buffer.midByte).toBe(false);
    expect(buffer.cursor).toBe(1);
    expect(buffer.changed).toBe(true);
  });

  it('takes nothing but digits in the hex pane', () => {
    const buffer = of(1);
    expect(typed(buffer, 'gz -')).toEqual([false, false, false, false]);
    expect(buffer.type('Enter')).toBe(false);
    expect(buffer.changed).toBe(false);
  });

  it('adds to the file when typing at its end', () => {
    const buffer = new HexBuffer();
    typed(buffer, '0061736d');
    expect(list(buffer)).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(buffer.cursor).toBe(4);
    typed(buffer, '4');
    expect(list(buffer)).toEqual([0x00, 0x61, 0x73, 0x6d, 0x40]);
  });

  it('grows as far as needed', () => {
    const buffer = new HexBuffer();
    typed(buffer, 'ab'.repeat(1000));
    expect(buffer.length).toBe(1000);
    expect(buffer.bytes().every((b) => b === 0xab)).toBe(true);
  });

  it('pushes the rest along when inserting', () => {
    const buffer = of(1, 2, 3);
    buffer.insert = true;
    buffer.moveTo(1);
    typed(buffer, 'a');
    expect(list(buffer)).toEqual([1, 0xa0, 2, 3]);
    typed(buffer, 'b');
    expect(list(buffer)).toEqual([1, 0xab, 2, 3]);
    expect(buffer.cursor).toBe(2);
  });

  it('writes whole characters in the text pane', () => {
    const buffer = of(0, 0, 0);
    buffer.pane = 'text';
    expect(typed(buffer, 'Hi')).toEqual([true, true]);
    expect(buffer.type('ä')).toBe(false); // not one byte
    expect(buffer.type('Tab')).toBe(false);
    expect(list(buffer)).toEqual([0x48, 0x69, 0]);
    buffer.insert = true;
    typed(buffer, '!');
    expect(list(buffer)).toEqual([0x48, 0x69, 0x21, 0]);
  });

  it('removes the byte under the cursor, or the one before it', () => {
    const buffer = of(1, 2, 3, 4);
    buffer.moveTo(1);
    expect(buffer.remove()).toBe(true);
    expect(list(buffer)).toEqual([1, 3, 4]);
    expect(buffer.cursor).toBe(1);
    expect(buffer.removeBefore()).toBe(true);
    expect(list(buffer)).toEqual([3, 4]);
    expect(buffer.cursor).toBe(0);
    expect(buffer.removeBefore()).toBe(false);
    buffer.moveTo(2);
    expect(buffer.remove()).toBe(false);
    expect(list(buffer)).toEqual([3, 4]);
  });

  it('takes back a half-typed byte with Backspace', () => {
    const buffer = of(1);
    buffer.moveTo(1);
    typed(buffer, 'c');
    expect(list(buffer)).toEqual([1, 0xc0]);
    expect(buffer.removeBefore()).toBe(true);
    expect(list(buffer)).toEqual([1]);
    expect(buffer.cursor).toBe(1);
  });

  it('keeps the cursor within the file and forgets a half-typed byte on moving', () => {
    const buffer = new HexBuffer(new Uint8Array(40));
    buffer.move(-5);
    expect(buffer.cursor).toBe(0);
    buffer.move(1000);
    expect(buffer.cursor).toBe(40);
    buffer.moveTo(20);
    typed(buffer, '1');
    buffer.move(1);
    expect(buffer.midByte).toBe(false);
    typed(buffer, '2');
    expect(buffer.byte(21)).toBe(0x20);
  });

  it('knows the edges of a row and of the file', () => {
    const buffer = new HexBuffer(new Uint8Array(40));
    buffer.moveTo(20);
    buffer.moveToEdge(false);
    expect(buffer.cursor).toBe(16);
    buffer.moveToEdge(true);
    expect(buffer.cursor).toBe(31);
    buffer.moveTo(35);
    buffer.moveToEdge(true);
    expect(buffer.cursor).toBe(40); // the last row ends behind the last byte
    buffer.moveToEdge(false, true);
    expect(buffer.cursor).toBe(0);
    buffer.moveToEdge(true, true);
    expect(buffer.cursor).toBe(40);
  });

  it('is unchanged until edited, and again once saved', () => {
    const buffer = of(1);
    buffer.move(1);
    expect(buffer.changed).toBe(false);
    typed(buffer, '00');
    expect(buffer.changed).toBe(true);
    buffer.markSaved();
    expect(buffer.changed).toBe(false);
    buffer.removeBefore();
    expect(buffer.changed).toBe(true);
  });
});

describe('describeCursor', () => {
  it('names the place, the byte and the size', () => {
    const buffer = new HexBuffer(new Uint8Array(2000).fill(0x7f));
    buffer.moveTo(16);
    expect(describeCursor(buffer)).toBe('Offset 00000010 (16), byte 7F (127), 2,000 bytes');
    buffer.moveTo(2000);
    expect(describeCursor(buffer)).toBe('Offset 000007D0 (2000), end of file, 2,000 bytes');
    expect(describeCursor(of(0))).toBe('Offset 00000000 (0), byte 00 (0), 1 byte');
  });
});
