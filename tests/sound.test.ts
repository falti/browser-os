import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { factoryReset } from '../src/boot';
import { FileSystem, fromBase64, Volume } from '../src/fs';
import { createSyscalls, startProcess, SyscallError, type ProcessEnv, type SoundHost } from '../src/process';
import { Shell } from '../src/shell';
import {
  checkSample,
  checkStart,
  checkTune,
  MAX_NOTES,
  MAX_SAMPLE_BYTES,
  noteFrequency,
  parseTune,
  Sound,
  SOUND_KEY,
  SoundError,
  tuneLength,
  type AudioBackend,
  type Note,
  type Sample,
  type Voice,
} from '../src/sound';
import { MemoryBackend } from '../src/storage/backend';
import { SysLog } from '../src/syslog';
import jingle from '../userland/programs/Jingle.tune?raw';
import tuneProgram from '../userland/programs/Tune.js?raw';
import { PROGRAMS as FIXTURES } from './fixtures/wasm.generated';
import { nodeSandbox } from './helpers/node-sandbox';

/** A backend that makes no sound and records what it was asked to play and to stop. */
function fakeAudio(ready = true) {
  const started: Voice[] = [];
  const stopped: Voice[] = [];
  const state = { ready, broken: false };
  /** How long after the call each stop was to take effect. */
  const after: number[] = [];
  const backend: AudioBackend = {
    ready: () => state.ready,
    start(voice) {
      if (state.broken) throw new Error('no device');
      started.push(voice);
      return (later = 0) => {
        stopped.push(voice);
        after.push(later);
      };
    },
  };
  return { backend, started, stopped, state, after };
}

const settled = async (promise: Promise<unknown>): Promise<boolean> => {
  let done = false;
  void promise.then(() => (done = true));
  await Promise.resolve();
  await Promise.resolve();
  return done;
};

describe('notes', () => {
  it('have the frequencies of the piano', () => {
    expect(noteFrequency('A4')).toBe(440);
    expect(noteFrequency('a5')).toBe(880);
    expect(noteFrequency('C4')).toBeCloseTo(261.63, 2);
    expect(noteFrequency('C#4')).toBeCloseTo(277.18, 2);
    expect(noteFrequency('Db4')).toBeCloseTo(277.18, 2);
    expect(noteFrequency('Bb3')).toBeCloseTo(233.08, 2);
    expect(noteFrequency('H3')).toBeCloseTo(246.94, 2);
    for (const bad of ['', 'X4', 'C', 'C10', 'C##4', '4C', 'constructor']) expect(noteFrequency(bad), bad).toBeNull();
  });
});

describe('a tune as text', () => {
  it('is notes by name or in Hertz, rests, and words that hold for what follows', () => {
    expect(parseTune('A4 440:50 -:100')).toEqual([
      { wave: 'square', freq: 440, ms: 200, volume: 1 },
      { wave: 'square', freq: 440, ms: 50, volume: 1 },
      { wave: 'square', freq: 0, ms: 100, volume: 1 },
    ]);
    expect(parseTune('sine len:80 vol:50 A4 NOISE 8000:10 sample3 a5')).toEqual([
      { wave: 'sine', freq: 440, ms: 80, volume: 0.5 },
      { wave: 'noise', freq: 8000, ms: 10, volume: 0.5 },
      { wave: 'sample', freq: 880, ms: 80, volume: 0.5, sample: 3 },
    ]);
    // A word that sets another sound ends the use of a sample.
    expect(parseTune('sample1 A4 triangle A4')[1]).toEqual({ wave: 'triangle', freq: 440, ms: 200, volume: 1 });
  });

  it('may span lines and carry comments', () => {
    expect(parseTune('; a tune\n  A4 ; the first\n\tA5\n').map((n) => n.freq)).toEqual([440, 880]);
    expect(parseTune('')).toEqual([]);
    expect(tuneLength(parseTune(jingle))).toBe(1540);
  });

  it('is refused with the word that is wrong', () => {
    for (const [text, message] of [
      ['A4 X9', 'X9: Not a note'],
      ['A4:', 'A4:: Not a note'],
      ['A4:1:2', 'A4:1:2: Not a note'],
      ['A4:fast', 'A4:fast: Not a note'],
      ['sample', 'sample: Not a note'],
      ['sample8 A4', 'A sample is numbered 0 to 7'],
      ['10', '10: A frequency must be 0 (a rest) or 20 to 20000 Hz'],
      ['30000', '30000: A frequency must be 0 (a rest) or 20 to 20000 Hz'],
      ['A4:0', '0: A note lasts 1 to 10000 milliseconds'],
      ['A4:10001', '10001: A note lasts 1 to 10000 milliseconds'],
      ['len:x', 'len:x: Not a note'],
      ['vol', 'vol: A number is missing'],
      ['vol:101 A4', 'vol:101: The volume is 0 to 100'],
    ] as const) {
      expect(() => parseTune(text), text).toThrow(new SoundError(message));
    }
  });

  it('has limits on its notes, its length and its text', () => {
    expect(parseTune('len:1 ' + 'A4 '.repeat(MAX_NOTES))).toHaveLength(MAX_NOTES);
    expect(() => parseTune('len:1 ' + 'A4 '.repeat(MAX_NOTES + 1))).toThrow('A tune has at most 256 notes');
    expect(tuneLength(parseTune('len:10000 A4 A4 A4 A4 A4 A4'))).toBe(60_000);
    expect(() => parseTune('len:10000 A4 A4 A4 A4 A4 A4 A4:1')).toThrow('A tune lasts at most 60 seconds');
    expect(() => parseTune(' '.repeat(8193))).toThrow('A tune is at most 8192 characters long');
  });
});

describe('a tune from a program', () => {
  it('is text, or a list of notes with defaults', () => {
    expect(checkTune('A4:10')).toEqual([{ wave: 'square', freq: 440, ms: 10, volume: 1 }]);
    expect(checkTune([{ note: 'A4' }, { freq: 100, ms: 5, wave: 'sine', volume: 0.25 }, {}, { note: '-' }, { note: 'A5', sample: 2 }])).toEqual([
      { wave: 'square', freq: 440, ms: 200, volume: 1 },
      { wave: 'sine', freq: 100, ms: 5, volume: 0.25 },
      { wave: 'square', freq: 0, ms: 200, volume: 1 },
      { wave: 'square', freq: 0, ms: 200, volume: 1 },
      { wave: 'sample', freq: 880, ms: 200, volume: 1, sample: 2 },
    ]);
  });

  it('comes back as fresh objects with the known fields only', () => {
    const given = { note: 'A4', ms: 10, url: 'https://example.com/x.mp3', onended: () => {}, __proto__: { evil: true } };
    const [note] = checkTune([given]);
    expect(note).not.toBe(given);
    expect(Object.keys(note!).sort()).toEqual(['freq', 'ms', 'volume', 'wave']);
    expect(Object.getPrototypeOf(note)).toBe(Object.prototype);
  });

  it('is refused when anything in it is of the wrong kind', () => {
    for (const bad of [
      undefined,
      null,
      42,
      { length: 1, 0: { note: 'A4' } },
      [null],
      ['A4'],
      [{ note: 44 }],
      [{ note: 'X9' }],
      [{ note: { toString: () => 'A4' } }],
      [{ freq: '440' }],
      [{ freq: NaN }],
      [{ freq: 5 }],
      [{ freq: 440, ms: '10' }],
      [{ freq: 440, ms: Infinity }],
      [{ freq: 440, ms: 0 }],
      [{ freq: 440, volume: 2 }],
      [{ freq: 440, volume: -1 }],
      [{ freq: 440, wave: 'custom' }],
      [{ freq: 440, wave: 'toString' }],
      [{ freq: 440, wave: 'sample' }],
      [{ freq: 440, sample: 8 }],
      [{ freq: 440, sample: 1.5 }],
      new Array(MAX_NOTES + 1).fill({ freq: 440, ms: 1 }),
      new Array(7).fill({ freq: 440, ms: 10_000 }),
    ]) {
      expect(() => checkTune(bad), JSON.stringify(bad)?.slice(0, 60)).toThrow(SoundError);
    }
  });
});

describe('a sample from a program', () => {
  it('is bytes read as signed values, copied', () => {
    const given = Uint8Array.of(0, 127, 128, 255);
    const sample = checkSample(given, 8000, undefined);
    expect(sample).toEqual({ data: Int8Array.of(0, 127, -128, -1), rate: 8000, loop: false });
    given[0] = 9;
    expect(sample.data[0]).toBe(0);
    expect(checkSample(Int8Array.of(-5), 48_000, true)).toEqual({ data: Int8Array.of(-5), rate: 48_000, loop: true });
    // A view of part of a buffer is that part only.
    expect(checkSample(new Uint8Array(Uint8Array.of(1, 2, 3, 4).buffer, 1, 2), 8000, false).data).toEqual(Int8Array.of(2, 3));
  });

  it('is refused when it is something else, too big, or at a rate out of range', () => {
    const one = Uint8Array.of(1);
    expect(() => checkSample(new Uint8Array(0), 8000, false)).toThrow('A sample holds 1 to 65536 bytes');
    expect(() => checkSample(new Uint8Array(MAX_SAMPLE_BYTES + 1), 8000, false)).toThrow('A sample holds 1 to 65536 bytes');
    expect(checkSample(new Uint8Array(MAX_SAMPLE_BYTES), 8000, false).data).toHaveLength(MAX_SAMPLE_BYTES);
    for (const bad of ['text', [1, 2], new Int16Array(2), new Float32Array(2), new ArrayBuffer(2), { length: 2 }, undefined]) {
      expect(() => checkSample(bad, 8000, false)).toThrow('A sample must be a Uint8Array or an Int8Array');
    }
    for (const rate of [999, 48_001, NaN, '8000', undefined]) expect(() => checkSample(one, rate, false), String(rate)).toThrow(SoundError);
    expect(() => checkSample(one, 8000, 'yes')).toThrow('loop must be true or false');
  });
});

describe('the sound system', () => {
  const tune = parseTune('A4:100 A5:100');

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('plays a tune and says when it is over', async () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    const over = sound.play(tune);
    expect(audio.started).toEqual([{ notes: tune, volume: 1, samples: new Map() }]);
    expect(sound.playing).toBe(1);
    vi.advanceTimersByTime(199);
    expect(await settled(over)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await settled(over)).toBe(true);
    expect(sound.playing).toBe(0);
    // Over by itself, it is not stopped a second time; a tune without length is over at once.
    expect(audio.stopped).toHaveLength(1);
    expect(await settled(sound.play([]))).toBe(true);
    expect(audio.started).toHaveLength(1);
  });

  it('sets a tune to begin later, and lets the one before it sound until then', async () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    const first = sound.play(tune);
    const second = sound.play(tune, { delay: 80 });
    // The first counts as over, but is only silenced when the second begins.
    expect(await settled(first)).toBe(true);
    expect(audio.started[1]!.delay).toBe(80);
    expect(audio.after).toEqual([80]);
    // The second takes its time from when it begins.
    vi.advanceTimersByTime(279);
    expect(await settled(second)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await settled(second)).toBe(true);
  });

  it('ends at once both a tune that has not begun and the one it was to replace', async () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    void sound.play(tune);
    const second = sound.play(tune, { delay: 80 });
    sound.stop(0);
    expect(await settled(second)).toBe(true);
    expect(audio.after).toEqual([80, 0, 0]);
    expect(audio.stopped.slice(1)).toEqual([audio.started[0], audio.started[1]]);
  });

  it('counts the time to a start from the time of day, within limits', () => {
    expect(checkStart(undefined, 1000)).toBe(0);
    expect(checkStart(1100, 1000)).toBe(100);
    expect(checkStart(900, 1000)).toBe(0);
    expect(checkStart(0, 1000)).toBe(0);
    expect(checkStart(99_999, 1000)).toBe(2000);
    expect(() => checkStart('soon', 1000)).toThrow(SoundError);
    expect(() => checkStart(Number.NaN, 1000)).toThrow(SoundError);
  });

  it('has four channels, and a tune takes the place of the one on its channel', async () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    const first = sound.play(tune, { channel: 0 });
    const other = sound.play(tune, { channel: 3 });
    expect(sound.playing).toBe(2);
    const second = sound.play(tune, { channel: 0 });
    expect(await settled(first)).toBe(true);
    expect(audio.stopped).toEqual([audio.started[0]]);
    expect(await settled(other)).toBe(false);
    expect(await settled(second)).toBe(false);
    expect(sound.playing).toBe(2);
    for (const channel of [-1, 4, 1.5, NaN]) expect(() => sound.play(tune, { channel }), String(channel)).toThrow(SoundError);
  });

  it('ends tunes on request: one channel, all, or those of one owner', async () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    const a = sound.play(tune, { channel: 0, owner: 'a' });
    const b = sound.play(tune, { channel: 1, owner: 'b' });
    const c = sound.play(tune, { channel: 2, owner: 'a' });
    sound.stop(1, 'a');
    expect(sound.playing).toBe(3);
    sound.stop(undefined, 'a');
    expect([await settled(a), await settled(b), await settled(c)]).toEqual([true, false, true]);
    sound.stop();
    expect(await settled(b)).toBe(true);
    expect(audio.stopped).toHaveLength(3);
    vi.advanceTimersByTime(1000);
    expect(audio.stopped).toHaveLength(3);
  });

  it('keeps the time of a tune that is not heard', async () => {
    for (const make of [
      () => new Sound(),
      () => new Sound({ backend: fakeAudio(false).backend }),
      () => {
        const off = new Sound({ backend: fakeAudio().backend });
        off.setOn(false);
        return off;
      },
    ]) {
      const over = make().play(tune);
      vi.advanceTimersByTime(199);
      expect(await settled(over)).toBe(false);
      vi.advanceTimersByTime(1);
      expect(await settled(over)).toBe(true);
    }
  });

  it('plays nothing while it is off or the browser is not ready, and falls silent when switched off', async () => {
    const audio = fakeAudio(false);
    const log = new SysLog();
    const sound = new Sound({ backend: audio.backend, log });
    void sound.play(tune, { owner: 'Tune.js' });
    expect(audio.started).toHaveLength(0);
    expect(log.entries().at(-1)).toMatchObject({
      level: 'debug',
      source: 'sound',
      message: 'Tune.js: 2 notes, 200 ms, channel 0, not heard: the browser waits for a click or a key first',
    });
    audio.state.ready = true;
    const over = sound.play(tune);
    expect(audio.started).toHaveLength(1);
    expect(log.entries().at(-1)!.message).toBe('system: 2 notes, 200 ms, channel 0, played');

    sound.setOn(false);
    expect(audio.stopped).toHaveLength(1);
    expect(await settled(over)).toBe(false);
    void sound.play(tune, { channel: 1 });
    expect(audio.started).toHaveLength(1);
    expect(log.entries().at(-1)!.message).toContain('not heard: sound is off');
    sound.setOn(true);
    void sound.play(tune, { channel: 1 });
    expect(audio.started).toHaveLength(2);
    expect(log.entries().filter((e) => e.level === 'info').map((e) => e.message)).toEqual(['Sound off', 'Sound on']);
  });

  it('survives a backend that fails, with a warning in the log', async () => {
    const audio = fakeAudio();
    audio.state.broken = true;
    const log = new SysLog();
    const sound = new Sound({ backend: audio.backend, log });
    const over = sound.play(tune);
    expect(log.entries().find((e) => e.level === 'warn')).toMatchObject({ source: 'sound', message: 'Could not play: no device' });
    vi.advanceTimersByTime(200);
    expect(await settled(over)).toBe(true);
  });

  it('keeps the switch and the volume in the store, under a key a factory reset removes', () => {
    const store = new MemoryBackend();
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend, store });
    expect([sound.on, sound.volume]).toEqual([true, 100]);
    sound.setVolume(40);
    sound.setOn(false);
    expect(JSON.parse(store.get(SOUND_KEY)!)).toEqual({ on: false, volume: 40 });
    // Another tab, or the next visit, finds them.
    const next = new Sound({ backend: audio.backend, store });
    expect([next.on, next.volume]).toEqual([false, 40]);
    next.setOn(true);
    expect(sound.on).toBe(true);
    void sound.play(tune);
    expect(audio.started[0]!.volume).toBe(0.4);
    for (const bad of [-1, 101, NaN]) expect(() => sound.setVolume(bad)).toThrow('The volume is 0 to 100');

    for (const junk of ['', 'nonsense', '[]', '{"on":"no","volume":"loud"}', '{"volume":900}']) {
      store.set(SOUND_KEY, junk);
      expect([sound.on, sound.volume], junk).toEqual([true, 100]);
    }
    store.set(SOUND_KEY, '{"on":false}');
    factoryReset(store);
    expect(store.get(SOUND_KEY)).toBeNull();
    expect(sound.on).toBe(true);
  });

  it('beeps on the last channel', () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    void sound.play(tune, { channel: 0 });
    sound.beep();
    expect(audio.started).toHaveLength(2);
    expect(audio.stopped).toHaveLength(0);
    expect(audio.started[1]!.notes).toEqual([{ wave: 'square', freq: 880, ms: 120, volume: 0.6 }]);
  });

  it('gives each program its own samples and ends its tunes with it', async () => {
    const audio = fakeAudio();
    const sound = new Sound({ backend: audio.backend });
    const one = sound.client('Tune.js');
    const two = sound.client('Tune.js');
    const sample: Sample = { data: Int8Array.of(1, 2), rate: 8000, loop: false };
    const sampled = parseTune('sample1 A4:100');
    expect(() => one.play(sampled, 0)).toThrow(new SoundError('There is no sample 1'));
    one.setSample(1, sample);
    expect(() => two.play(sampled, 0)).toThrow('There is no sample 1');
    expect(() => sound.play(sampled)).toThrow('There is no sample 1');
    const mine = one.play(sampled, 0);
    expect(audio.started[0]!.samples.get(1)).toBe(sample);
    const theirs = two.play(tune, 1);

    // The other run of the same program is another owner.
    two.stop();
    expect([await settled(mine), await settled(theirs)]).toEqual([false, true]);
    one.stop(1);
    expect(await settled(mine)).toBe(false);
    one.dispose();
    expect(await settled(mine)).toBe(true);
    expect(sound.playing).toBe(0);
    expect(() => one.play(sampled, 0)).toThrow('There is no sample 1');
    one.setSample(1, sample);
    one.setSample(1, null);
    expect(() => one.play(sampled, 0)).toThrow('There is no sample 1');
  });
});

/** A sound host that records what reaches it and is over at once. */
function recordingHost() {
  const calls: unknown[][] = [];
  const host: SoundHost = {
    play: async (notes: Note[], channel: number) => void calls.push(['play', notes.length, channel]),
    stop: (channel?: number) => void calls.push(['stop', channel]),
    setSample: (slot: number, sample: Sample | null) => void calls.push(['sample', slot, sample && sample.data.length, sample?.rate, sample?.loop]),
  };
  return { calls, host };
}

describe('the sound system calls', () => {
  let fs: FileSystem;
  let printed: string[];
  let env: ProcessEnv;
  let recorded: ReturnType<typeof recordingHost>;

  beforeEach(() => {
    fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
    printed = [];
    recorded = recordingHost();
    const shell = new Shell(fs);
    env = {
      fs,
      cwd: 'RAM:',
      print: (text) => printed.push(text),
      input: async () => '',
      system: (line) => shell.run(line),
      sound: recorded.host,
    };
  });

  const run = (source: string | Uint8Array, args: string[] = []) =>
    new Promise<string | undefined>((resolve) => {
      startProcess({ name: 'RAM:Test', source, args, env, sandbox: nodeSandbox(), onExit: resolve });
    });

  it('check what they are given before the sound system sees it', () => {
    const call = createSyscalls(env);
    expect(call('sound.play', ['A4 A5', 2, true])).toBeInstanceOf(Promise);
    expect(call('sound.play', [[{ note: 'A4' }]])).toBeUndefined();
    call('sound.sample', [3, Uint8Array.of(1, 2, 3), 8000, true]);
    call('sound.sample', [3, null]);
    call('sound.stop', []);
    call('sound.stop', [1]);
    expect(recorded.calls).toEqual([
      ['play', 2, 2],
      ['play', 1, 0],
      ['sample', 3, 3, 8000, true],
      ['sample', 3, null, undefined, undefined],
      ['stop', undefined],
      ['stop', 1],
    ]);
    recorded.calls.length = 0;
    for (const [name, args] of [
      ['sound.play', ['X9']],
      ['sound.play', [{ note: 'A4' }]],
      ['sound.play', ['A4', 4]],
      ['sound.play', ['A4', '1']],
      ['sound.stop', [9]],
      ['sound.stop', [null]],
      ['sound.sample', [8, Uint8Array.of(1), 8000]],
      ['sound.sample', [0, [1, 2], 8000]],
      ['sound.sample', [0, Uint8Array.of(1)]],
      ['sound.sample', [0, undefined]],
    ] as const) {
      expect(() => call(name, [...args]), `${name} ${JSON.stringify(args)}`).toThrow(SoundError);
    }
    expect(() => call('sound.play', ['A4', 0, 'yes'])).toThrow(SyscallError);
    expect(recorded.calls).toEqual([['play', 1, 0]]);
  });

  it('fail politely without a sound system', () => {
    const call = createSyscalls({ ...env, sound: undefined });
    for (const name of ['sound.play', 'sound.stop', 'sound.sample']) expect(() => call(name, ['A4'])).toThrow('No sound system');
  });

  it('serve a JavaScript program, which is told what is wrong with a tune', async () => {
    const error = await run(
      [
        "await sound.play('A4:10 A5:10', 1);",
        "await sound.start([{ note: 'C4', ms: 10 }]);",
        'await sound.sample(2, new Int8Array([1, -1]), { rate: 4000, loop: true });',
        'await sound.sample(1, new Uint8Array(3));',
        'await sound.sample(2);',
        'await sound.beep();',
        'await sound.stop(1);',
        'await sound.stop();',
        "try { await sound.play('X9'); } catch (e) { print(e.code + ': ' + e.message); }",
        "print(Object.isFrozen(sound), typeof sound.play, Object.keys(sound).join(' '));",
      ].join('\n'),
    );
    expect(error).toBeUndefined();
    expect(recorded.calls).toEqual([
      ['play', 2, 1],
      ['play', 1, 0],
      ['sample', 2, 2, 4000, true],
      ['sample', 1, 3, 8000, false],
      ['sample', 2, null, undefined, undefined],
      ['play', 1, 3],
      ['stop', 1],
      ['stop', undefined],
    ]);
    expect(printed).toEqual(['bad-sound: X9: Not a note', 'true function play start stop beep sample']);
  });

  it('wait for the end of a tune that is played, not of one that is started', async () => {
    const sound = new Sound();
    env.sound = sound.client('Test');
    const error = await run(
      [
        'let t = performance.now();',
        "await sound.start('A4:5000', 1);",
        "print(performance.now() - t < 1000 ? 'went on' : 'waited');",
        't = performance.now();',
        "await sound.play('A4:60');",
        "print(performance.now() - t >= 50 ? 'waited' : 'went on');",
      ].join('\n'),
    );
    expect(error).toBeUndefined();
    expect(printed).toEqual(['went on', 'waited']);
    expect(sound.playing).toBe(1);
  });

  it('serve the seeded Tune.js, with and without arguments', async () => {
    expect(await run(tuneProgram)).toBeUndefined();
    expect(recorded.calls).toEqual([
      ['sample', 0, 1600, 8000, false],
      ['play', 8, 1],
      ['play', 9, 2],
      ['play', 15, 0],
    ]);
    expect(printed).toEqual(['Playing the "Ode to Joy" on three channels. Ctrl+C stops it.']);
    recorded.calls.length = 0;
    expect(await run(tuneProgram, ['C4', 'E4:400'])).toBeUndefined();
    expect(recorded.calls).toEqual([['play', 2, 0]]);
    expect(await run(tuneProgram, ['nonsense'])).toBe('Error: nonsense: Not a note');
  });

  it('serve a WebAssembly program through the import module "bos"', async () => {
    const sound = new Sound();
    const client = sound.client('Sound.wasm');
    const seen: unknown[][] = [];
    env.sound = {
      play: (notes, channel) => {
        seen.push(['play', notes.map((n) => `${n.wave} ${Math.round(n.freq)} ${n.ms}`).join(', '), channel]);
        return client.play(notes, channel);
      },
      stop: (channel) => {
        seen.push(['stop', channel, sound.playing]);
        client.stop(channel);
      },
      setSample: (slot, sample) => {
        seen.push(['sample', slot, sample && [...sample.data], sample?.rate, sample?.loop]);
        client.setSample(slot, sample);
      },
    };
    expect(await run(fromBase64(FIXTURES.Sound!))).toBeUndefined();
    expect(printed).toEqual(['sample: ok', 'start: ok', 'play: ok', 'bad: invalid name', 'no sample: invalid name', 'done']);
    expect(seen).toEqual([
      ['sample', 2, [0, 127, 0, -128], 8000, true],
      ['play', 'sample 262 5000', 1],
      ['play', 'triangle 440 30, triangle 0 10, triangle 880 30', 0],
      ['play', 'sample 262 200', 0],
      // The started tune was still playing when the program ended it.
      ['stop', 1, 1],
    ]);
    expect(sound.playing).toBe(0);
  });
});

describe('beep, play and sound in the Shell', () => {
  let fs: FileSystem;
  let audio: ReturnType<typeof fakeAudio>;
  let sound: Sound;
  let shell: Shell;

  beforeEach(() => {
    vi.useFakeTimers();
    fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
    audio = fakeAudio();
    sound = new Sound({ backend: audio.backend });
    shell = new Shell(fs, { cwd: 'RAM:', host: { sound } });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('play notes from the line or from a file', () => {
    expect(shell.run('play C4 E4:400 -:100 sine 440')).toEqual({ output: '', ok: true, clear: false });
    expect(audio.started[0]!.notes.map((n) => `${n.wave} ${Math.round(n.freq)} ${n.ms}`)).toEqual([
      'square 262 200',
      'square 330 400',
      'square 0 100',
      'sine 440 200',
    ]);
    fs.writeFile('RAM:Jingle.tune', jingle);
    expect(shell.run('play jingle.tune').ok).toBe(true);
    expect(audio.started[1]!.notes).toHaveLength(7);
    expect(shell.run('beep').ok).toBe(true);
    expect(audio.started).toHaveLength(3);
  });

  it('say what is wrong', () => {
    fs.writeBytes('RAM:blob', Uint8Array.of(0, 255));
    expect(shell.run('play')).toMatchObject({ ok: false, output: 'Required argument missing' });
    expect(shell.run('play C4 X9')).toMatchObject({ ok: false, output: 'play: X9: Not a note' });
    expect(shell.run('play Nothing.tune')).toMatchObject({ ok: false, output: 'play: Nothing.tune: Not a note' });
    expect(shell.run('play blob')).toMatchObject({ ok: false, output: 'play: blob is not an 8SVX or WAV file. For bare 8-bit values: play blob raw [rate]' });
    expect(shell.run('play sample0 A4')).toMatchObject({ ok: false, output: 'play: There is no sample 0' });
    expect(shell.run('beep now')).toMatchObject({ ok: false, output: 'Too many arguments' });
    expect(shell.run('sound loud')).toMatchObject({ ok: false, output: 'loud: Must be on, off, stop or a volume from 0 to 100' });
    expect(shell.run('sound 101')).toMatchObject({ ok: false, output: 'sound: The volume is 0 to 100' });
    expect(audio.started).toHaveLength(0);
  });

  it('switch the sound, set the volume and end all tunes', () => {
    expect(shell.run('sound').output).toBe('Sound is on, volume 100');
    expect(shell.run('sound OFF').output).toBe('Sound is off, volume 100');
    expect(sound.on).toBe(false);
    expect(shell.run('sound 35').output).toBe('Sound is off, volume 35');
    expect(shell.run('sound on').output).toBe('Sound is on, volume 35');
    shell.run('play A4:5000');
    expect(sound.playing).toBe(1);
    expect(shell.run('sound stop')).toMatchObject({ ok: true, output: '' });
    expect(sound.playing).toBe(0);
  });

  it('fail politely without a sound system', () => {
    const bare = new Shell(fs);
    expect(bare.run('beep')).toMatchObject({ ok: false, output: 'beep: No sound system' });
    expect(bare.run('play C4')).toMatchObject({ ok: false, output: 'play: No sound system' });
    expect(bare.run('sound off')).toMatchObject({ ok: false, output: 'sound: No sound system' });
  });
});
