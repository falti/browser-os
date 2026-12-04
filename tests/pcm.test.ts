import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileSystem } from '../src/boot';
import { FileSystem, Volume } from '../src/fs';
import { Shell } from '../src/shell';
import { decodePcm, encode8svx, MAX_PCM_BYTES, pcmFormat, Sound, SoundError, type AudioBackend, type Voice } from '../src/sound';
import { MemoryBackend } from '../src/storage/backend';
import { isSound } from '../src/ui/drawer-model';

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const u32le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const u16le = (n: number) => [n & 255, (n >> 8) & 255];

/** A WAV file as a program would write it: a "fmt " chunk and the values. */
function wav(values: number[], options: { rate?: number; channels?: number; bits?: number; format?: number } = {}): Uint8Array {
  const { rate = 11025, channels = 1, bits = 8, format = 1 } = options;
  const fmt = [...u16le(format), ...u16le(channels), ...u32le(rate), ...u32le(rate * channels), ...u16le(channels), ...u16le(bits)];
  const pad = values.length & 1 ? [0] : [];
  const body = [...ascii('WAVE'), ...ascii('fmt '), ...u32le(16), ...fmt, ...ascii('data'), ...u32le(values.length), ...values, ...pad];
  return Uint8Array.from([...ascii('RIFF'), ...u32le(body.length), ...body]);
}

describe('an 8SVX file', () => {
  it('is written and read back the same', () => {
    const data = Int8Array.of(0, 127, -128, -1, 5);
    const file = encode8svx({ data, rate: 8363, loop: false });
    expect(pcmFormat(file)).toBe('8svx');
    // An odd body is padded, and the lengths say so.
    expect(file.length).toBe(54);
    expect(new DataView(file.buffer).getUint32(4)).toBe(46);
    const recording = decodePcm(file);
    expect(recording).toEqual({ data, rate: 8363, loop: false, format: '8svx' });
    // What comes back is a copy.
    file[48] = 99;
    expect(recording.data[0]).toBe(0);
  });

  it('may hold other chunks before its values, and one cut short is played as far as it goes', () => {
    const file = encode8svx({ data: Int8Array.of(1, 2, 3, 4), rate: 8000, loop: false });
    const name = [...ascii('NAME'), 0, 0, 0, 3, ...ascii('Hi!'), 0];
    const withName = Uint8Array.from([...file.subarray(0, 40), ...name, ...file.subarray(40)]);
    expect(decodePcm(withName).data).toEqual(Int8Array.of(1, 2, 3, 4));
    expect(decodePcm(file.subarray(0, 50)).data).toEqual(Int8Array.of(1, 2));
  });

  it('is refused when it is damaged, compressed, empty or at a rate that cannot be played', () => {
    const file = encode8svx({ data: Int8Array.of(1, 2), rate: 8000, loop: false });
    expect(() => decodePcm(file.subarray(0, 40))).toThrow(new SoundError('The 8SVX file is damaged'));
    expect(() => decodePcm(file.subarray(0, 12))).toThrow('The 8SVX file is damaged');
    const compressed = file.slice();
    compressed[35] = 1;
    expect(() => decodePcm(compressed)).toThrow('The 8SVX file is compressed, which this system cannot read');
    expect(() => decodePcm(encode8svx({ data: new Int8Array(0), rate: 8000, loop: false }))).toThrow('The recording is empty');
    expect(() => decodePcm(encode8svx({ data: Int8Array.of(1), rate: 500, loop: false }))).toThrow(
      'A rate of 500 cannot be played; it must be 1000 to 48000',
    );
  });
});

describe('a WAV file', () => {
  it('is read as unsigned values', () => {
    const file = wav([128, 255, 0, 127, 129]);
    expect(pcmFormat(file)).toBe('wav');
    expect(decodePcm(file)).toEqual({ data: Int8Array.of(0, 127, -128, -1, 1), rate: 11025, loop: false, format: 'wav' });
  });

  it('has its channels mixed into one', () => {
    expect(decodePcm(wav([228, 28, 128, 138, 0, 0, 77], { channels: 2 })).data).toEqual(Int8Array.of(0, 5, -128));
  });

  it('is refused when it is not 8-bit PCM, or damaged', () => {
    expect(() => decodePcm(wav([0, 0, 0, 0], { bits: 16 }))).toThrow(new SoundError('Only WAV files with 8-bit PCM can be played'));
    expect(() => decodePcm(wav([0, 0], { format: 3 }))).toThrow('Only WAV files with 8-bit PCM can be played');
    expect(() => decodePcm(wav([0, 0], { channels: 0 }))).toThrow('The WAV file is damaged');
    expect(() => decodePcm(wav([1, 2]).subarray(0, 30))).toThrow('The WAV file is damaged');
    expect(() => decodePcm(wav([1, 2], { rate: 96_000 }))).toThrow('A rate of 96000 cannot be played');
    expect(() => decodePcm(wav([]))).toThrow('The recording is empty');
  });
});

describe('raw values', () => {
  it('are signed bytes at the rate that is told, or 8000', () => {
    expect(decodePcm(Uint8Array.of(0, 127, 128, 255), {})).toEqual({ data: Int8Array.of(0, 127, -128, -1), rate: 8000, loop: false, format: 'raw' });
    expect(decodePcm(Uint8Array.of(1), { rate: 22050 }).rate).toBe(22050);
    // Told to, even a file with a header is taken as it is.
    expect(decodePcm(wav([128]), {}).data).toHaveLength(46);
  });

  it('are only taken when asked for', () => {
    expect(pcmFormat(Uint8Array.of(1, 2, 3))).toBeNull();
    expect(pcmFormat(Uint8Array.from(ascii('FORM....ILBM')))).toBeNull();
    expect(() => decodePcm(Uint8Array.of(1, 2, 3))).toThrow(new SoundError('Not an 8SVX or WAV file'));
    expect(() => decodePcm(new Uint8Array(0))).toThrow('Not an 8SVX or WAV file');
  });

  it('have limits on their size and their length', () => {
    expect(decodePcm(new Uint8Array(MAX_PCM_BYTES), { rate: 48_000 }).data).toHaveLength(MAX_PCM_BYTES);
    expect(() => decodePcm(new Uint8Array(MAX_PCM_BYTES + 1), { rate: 48_000 })).toThrow('A recording holds at most 1024K');
    expect(decodePcm(new Uint8Array(60_000), { rate: 1000 }).data).toHaveLength(60_000);
    expect(() => decodePcm(new Uint8Array(60_001), { rate: 1000 })).toThrow('A recording lasts at most 60 seconds');
    for (const rate of [999, 48_001, NaN]) expect(() => decodePcm(Uint8Array.of(1), { rate })).toThrow(SoundError);
  });
});

describe('playing recordings', () => {
  let fs: FileSystem;
  let started: Voice[];
  let sound: Sound;
  let shell: Shell;

  beforeEach(() => {
    vi.useFakeTimers();
    fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 2 * 1024 * 1024 })]);
    started = [];
    const backend: AudioBackend = { ready: () => true, start: (voice) => (started.push(voice), () => {}) };
    sound = new Sound({ backend });
    shell = new Shell(fs, { cwd: 'RAM:', host: { sound } });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the sound system plays one once, as recorded, for as long as it lasts', async () => {
    const sample = { data: new Int8Array(4000), rate: 8000, loop: true };
    let over = false;
    void sound.playSample(sample, { channel: 2 }).then(() => (over = true));
    expect(started[0]!.notes).toEqual([{ wave: 'sample', freq: 440, ms: 500, volume: 1, sample: 0 }]);
    expect(started[0]!.samples.get(0)).toMatchObject({ rate: 8000, loop: false });
    expect(started[0]!.samples.get(0)!.data).toBe(sample.data);
    await vi.advanceTimersByTimeAsync(499);
    expect(over).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(over).toBe(true);
  });

  it('the Shell plays 8SVX and WAV files by what they are, not by their names', () => {
    fs.writeBytes('RAM:Bell', encode8svx({ data: new Int8Array(12_000), rate: 8000, loop: false }));
    fs.writeBytes('RAM:Click.wav', wav([128, 200, 128, 50]));
    expect(shell.run('play bell')).toEqual({ output: 'bell: 8SVX, 8000 Hz, 1.5 seconds', ok: true, clear: false });
    expect(shell.run('play Click.wav').output).toBe('Click.wav: WAV, 11025 Hz, 0.0 seconds');
    expect(started.map((v) => v.samples.get(0)!.data.length)).toEqual([12_000, 4]);
    expect(sound.playing).toBe(1);
  });

  it('the Shell plays any file as raw values when told to', () => {
    fs.writeBytes('RAM:Noise', Uint8Array.of(0, 200, 7, 255));
    fs.writeFile('RAM:Text', 'abcd');
    expect(shell.run('play Noise raw').output).toBe('Noise: raw, 8000 Hz, 0.0 seconds');
    expect(shell.run('play Noise RAW 22050').output).toBe('Noise: raw, 22050 Hz, 0.0 seconds');
    expect(shell.run('play Text raw').ok).toBe(true);
    expect(started.map((v) => [...v.samples.get(0)!.data])).toEqual([
      [0, -56, 7, -1],
      [0, -56, 7, -1],
      [97, 98, 99, 100],
    ]);
  });

  it('the Shell says what is wrong with a file', () => {
    fs.writeBytes('RAM:Noise', Uint8Array.of(0, 200, 7, 255));
    fs.writeBytes('RAM:Wide.wav', wav([0, 0], { bits: 16 }));
    fs.makeDir('RAM:Box');
    expect(shell.run('play Noise')).toMatchObject({
      ok: false,
      output: 'play: Noise is not an 8SVX or WAV file. For bare 8-bit values: play Noise raw [rate]',
    });
    expect(shell.run('play Wide.wav')).toMatchObject({ ok: false, output: 'play: Only WAV files with 8-bit PCM can be played' });
    expect(shell.run('play Noise raw fast')).toMatchObject({ ok: false, output: 'fast: Not a rate' });
    expect(shell.run('play Noise raw 8000 now')).toMatchObject({ ok: false, output: 'Too many arguments' });
    expect(shell.run('play Noise raw 5')).toMatchObject({ ok: false, output: 'play: A rate of 5 cannot be played; it must be 1000 to 48000' });
    expect(shell.run('play Nothing raw')).toMatchObject({ ok: false, output: 'Nothing: Object not found' });
    expect(shell.run('play Box raw').ok).toBe(false);
    // In quotes, "raw" is a word of a tune like any other, and no note.
    expect(shell.run('play Noise "raw"')).toMatchObject({ ok: false, output: 'play: raw: Not a note' });
    expect(started).toHaveLength(0);
  });

  it('a new disk holds a chime that can be played', () => {
    const disks = createFileSystem(new MemoryBackend());
    const recording = decodePcm(disks.readBytes('Work:Projects/Chime.8svx'));
    expect(recording).toMatchObject({ rate: 8000, format: '8svx' });
    expect(recording.data).toHaveLength(5600);
    // Loud at its start, nearly gone at its end, and never clipped.
    const peak = (from: number, to: number) => Math.max(...recording.data.subarray(from, to).map(Math.abs));
    expect(peak(0, 400)).toBeGreaterThan(60);
    expect(peak(0, 5600)).toBeLessThan(128);
    expect(peak(5200, 5600)).toBeLessThan(8);
    expect(new Shell(disks, { cwd: 'Work:', host: { sound } }).run('play Projects/Chime.8svx').output).toBe('Projects/Chime.8svx: 8SVX, 8000 Hz, 0.7 seconds');
  });
});

describe('isSound', () => {
  it('tells recordings by the ending of their names', () => {
    for (const name of ['Chime.8svx', 'BELL.8SVX', 'a.iff', 'Click.wav']) expect(isSound(name), name).toBe(true);
    for (const name of ['Jingle.tune', 'wav', '.wav', 'Click.wav.txt', 'Tune.js']) expect(isSound(name), name).toBe(false);
  });
});
