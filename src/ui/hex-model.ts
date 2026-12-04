/** The DOM-free half of the hex editor: the bytes, the cursor, and what a key does to them. */

/** Bytes in one row of the view. */
export const ROW = 16;

/** The two halves of the view: the bytes as hexadecimal numbers, and as characters. */
export type HexPane = 'hex' | 'text';

const hex = (value: number, digits: number) => value.toString(16).toUpperCase().padStart(digits, '0');

/** A byte as two hexadecimal digits. */
export const hexByte = (byte: number) => hex(byte, 2);

/** An offset as it stands at the start of a row. */
export const hexOffset = (offset: number) => hex(offset, 8);

/** A byte as a character: itself when it is printable ASCII, a dot otherwise. */
export const byteChar = (byte: number) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.');

/**
 * The bytes of a file while they are edited. The cursor is on a byte, or behind the last one,
 * where typing adds to the file. Typing overwrites, unless `insert` is set.
 */
export class HexBuffer {
  private data: Uint8Array;
  private size: number;
  private at = 0;
  /** True between the two digits of a byte: the next digit completes the byte under the cursor. */
  private half = false;
  private dirty = false;

  pane: HexPane = 'hex';
  insert = false;

  constructor(bytes: Uint8Array = new Uint8Array()) {
    this.data = bytes.slice();
    this.size = bytes.length;
  }

  get length(): number {
    return this.size;
  }

  /** The place of the cursor: 0 to `length`. */
  get cursor(): number {
    return this.at;
  }

  /** True when the first digit of a byte has been typed and the second is awaited. */
  get midByte(): boolean {
    return this.half;
  }

  /** True when the bytes were changed since they were loaded or `markSaved` was called. */
  get changed(): boolean {
    return this.dirty;
  }

  markSaved(): void {
    this.dirty = false;
  }

  /** The byte at `index`, or undefined behind the end. */
  byte(index: number): number | undefined {
    return index >= 0 && index < this.size ? this.data[index] : undefined;
  }

  /** A copy of all the bytes. */
  bytes(): Uint8Array {
    return this.data.slice(0, this.size);
  }

  /** Puts the cursor on `index`, kept within the file. */
  moveTo(index: number): void {
    this.at = Math.min(Math.max(0, Math.trunc(index)), this.size);
    this.half = false;
  }

  move(delta: number): void {
    this.moveTo(this.at + delta);
  }

  /** To the start or the end of the cursor's row, or with `whole` of the file. */
  moveToEdge(end: boolean, whole = false): void {
    if (whole) this.moveTo(end ? this.size : 0);
    else {
      const start = this.at - (this.at % ROW);
      this.moveTo(end ? Math.min(start + ROW - 1, this.size) : start);
    }
  }

  /**
   * A key that stands for one character. In the hex pane a digit is half a byte, in the text
   * pane a printable ASCII character is a whole one. False if the key means nothing here.
   */
  type(key: string): boolean {
    if (this.pane === 'text') {
      const code = key.length === 1 ? key.charCodeAt(0) : -1;
      if (code < 0x20 || code > 0x7e) return false;
      this.place(code);
      this.at++;
      return true;
    }
    if (!/^[0-9a-f]$/i.test(key)) return false;
    const digit = parseInt(key, 16);
    if (this.half) {
      this.data[this.at] = (this.data[this.at]! & 0xf0) | digit;
      this.half = false;
      this.at++;
    } else {
      // Overwriting keeps the low digit, so that one keystroke changes one digit.
      const old = this.insert || this.at === this.size ? 0 : this.data[this.at]!;
      this.place((digit << 4) | (old & 0x0f));
      this.half = true;
    }
    this.dirty = true;
    return true;
  }

  /** Removes the byte under the cursor (Delete). False behind the end. */
  remove(): boolean {
    if (this.at >= this.size) return false;
    this.data.copyWithin(this.at, this.at + 1, this.size);
    this.size--;
    this.half = false;
    this.dirty = true;
    return true;
  }

  /** Removes the byte before the cursor (Backspace). False at the start. */
  removeBefore(): boolean {
    // Between the two digits, the byte being typed is the one to take back.
    if (this.half) return this.remove();
    if (this.at === 0) return false;
    this.at--;
    return this.remove();
  }

  /** Writes a byte at the cursor: a new one when inserting or at the end, else over the old. */
  private place(value: number): void {
    if (this.insert || this.at === this.size) {
      if (this.size === this.data.length) {
        const grown = new Uint8Array(Math.max(64, this.data.length * 2));
        grown.set(this.data);
        this.data = grown;
      }
      this.data.copyWithin(this.at + 1, this.at, this.size);
      this.size++;
    }
    this.data[this.at] = value;
    this.dirty = true;
  }
}

/** What the status line says about the cursor's place. */
export function describeCursor(buffer: HexBuffer): string {
  const { cursor, length } = buffer;
  const byte = buffer.byte(cursor);
  const where = `Offset ${hexOffset(cursor)} (${cursor})`;
  const what = byte === undefined ? 'end of file' : `byte ${hexByte(byte)} (${byte})`;
  return `${where}, ${what}, ${length.toLocaleString('en-US')} ${length === 1 ? 'byte' : 'bytes'}`;
}
