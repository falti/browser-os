import { beforeEach, describe, expect, it } from 'vitest';
import { FileSystem, fromBase64, toBase64, Volume } from '../src/fs';
import { MemoryBackend } from '../src/storage/backend';

const everyByte = Uint8Array.from({ length: 256 }, (_, i) => i);
const utf8 = (text: string) => new TextEncoder().encode(text);

let backend: MemoryBackend;
let fs: FileSystem;

beforeEach(() => {
  backend = new MemoryBackend();
  fs = new FileSystem([new Volume('RAM', backend, { capacity: 4096 })]);
});

describe('base64', () => {
  it('goes there and back, also for more than one chunk', () => {
    const big = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256);
    expect(fromBase64(toBase64(big))).toEqual(big);
    expect(toBase64(new Uint8Array(0))).toBe('');
  });
});

describe('binary files', () => {
  it('give back exactly the bytes that were written', () => {
    fs.writeBytes('RAM:blob', everyByte);
    expect(fs.readBytes('RAM:blob')).toEqual(everyByte);
    expect(fs.stat('RAM:blob')).toMatchObject({ type: 'file', size: 256, binary: true });
  });

  it('count their real size against the disk', () => {
    fs.writeBytes('RAM:blob', everyByte);
    expect(fs.volumes()[0]).toMatchObject({ used: 256 });
    expect(() => fs.writeBytes('RAM:big', new Uint8Array(4096).fill(200))).toThrow('Disk full');
    fs.remove('RAM:blob');
    expect(fs.volumes()[0]).toMatchObject({ used: 0 });
  });

  it('are ordinary text files when the bytes spell text', () => {
    fs.writeBytes('RAM:note', utf8('Grüße €\n'));
    expect(fs.readFile('RAM:note')).toBe('Grüße €\n');
    expect(fs.stat('RAM:note').binary).toBeUndefined();
    // And text read as bytes is its UTF-8.
    fs.writeFile('RAM:other', 'Grüße €\n');
    expect(fs.readBytes('RAM:other')).toEqual(utf8('Grüße €\n'));
  });

  it('keep a byte order mark and treat a NUL as binary', () => {
    const bom = Uint8Array.of(0xef, 0xbb, 0xbf, 0x68, 0x69);
    fs.writeBytes('RAM:bom', bom);
    expect(fs.readBytes('RAM:bom')).toEqual(bom);
    fs.writeBytes('RAM:nul', Uint8Array.of(0x61, 0, 0x62));
    expect(fs.stat('RAM:nul').binary).toBe(true);
  });

  it('become text again when text is written over them, and the other way round', () => {
    fs.writeBytes('RAM:f', everyByte);
    fs.writeFile('RAM:f', 'now text');
    expect(fs.stat('RAM:f')).toMatchObject({ size: 8 });
    expect(fs.stat('RAM:f').binary).toBeUndefined();
    expect(fs.readBytes('RAM:f')).toEqual(utf8('now text'));
    fs.writeBytes('RAM:f', everyByte);
    expect(fs.stat('RAM:f').binary).toBe(true);
  });

  it('append bytes, and text to a binary file, without harming what is there', () => {
    fs.writeBytes('RAM:f', Uint8Array.of(0xff, 0x00));
    fs.writeBytes('RAM:f', Uint8Array.of(0x01), { append: true });
    fs.writeFile('RAM:f', 'é', { append: true });
    expect(fs.readBytes('RAM:f')).toEqual(Uint8Array.of(0xff, 0x00, 0x01, 0xc3, 0xa9));
    // Two halves that are not text alone can be text together.
    fs.writeBytes('RAM:g', Uint8Array.of(0xc3));
    expect(fs.stat('RAM:g').binary).toBe(true);
    fs.writeBytes('RAM:g', Uint8Array.of(0xa9), { append: true });
    expect(fs.readFile('RAM:g')).toBe('é');
    expect(fs.stat('RAM:g').binary).toBeUndefined();
  });

  it('survive a copy', () => {
    fs.writeBytes('RAM:blob', everyByte);
    fs.makeDir('RAM:Box');
    fs.copy('RAM:blob', 'RAM:Box');
    expect(fs.readBytes('RAM:Box/blob')).toEqual(everyByte);
    expect(fs.stat('RAM:Box/blob').binary).toBe(true);
  });

  it('can be looked at as text, roughly, and respect protection', () => {
    fs.writeBytes('RAM:blob', Uint8Array.of(0x68, 0x69, 0xff, 0x00));
    expect(fs.readFile('RAM:blob')).toBe('hi�\u0000');
    fs.setProtection('RAM:blob', '--------');
    expect(() => fs.readBytes('RAM:blob')).toThrow('Object is protected');
    expect(() => fs.writeBytes('RAM:blob', everyByte)).toThrow('Object is protected');
  });

  it('are read by a second FileSystem on the same store', () => {
    fs.writeBytes('RAM:blob', everyByte);
    const again = new FileSystem([new Volume('RAM', backend, { capacity: 4096 })]);
    expect(again.readBytes('RAM:blob')).toEqual(everyByte);
  });
});
