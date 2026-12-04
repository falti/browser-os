import { beforeEach, describe, expect, it } from 'vitest';
import { assembleProgram } from '../src/compiler/wat';
import { FileSystem, fromBase64, Volume } from '../src/fs';
import { startProcess, type Gadget, type ProcessEnv, type TrackerGadget, type WindowEvent } from '../src/process';
import { PROGRAMS as SEEDED } from '../src/seed-programs.generated';
import type { Note, Sample } from '../src/sound';
import { MemoryBackend } from '../src/storage/backend';
import { ProgramWindows } from '../src/ui/program-windows';
import trackerSong from '../userland/programs/Tracker.song?raw';
import trackerSource from '../userland/programs/Tracker.wat?raw';
import { nodeSandbox } from './helpers/node-sandbox';

// The tracker is a program in WebAssembly text. These run the assembled module as the
// browser does (see wasm.test.ts), with a window that is only data and a sound system
// that only takes notes of what it is asked to play.

const tracker = fromBase64(SEEDED.Tracker!);
const EMPTY = '--- 0 000|--- 0 000|--- 0 000|--- 0 000';

interface Played {
  channel: number;
  note: Note;
  /** When it sounds, and how long before that it was handed over. */
  at: number;
  early: number;
}

let fs: FileSystem;
let played: Played[];
let stopped: (number | undefined)[];
let samples: Map<number, Sample>;
let shown: Gadget[];
let title: string;
let emit: (event: WindowEvent) => void;
let env: ProcessEnv;
let over: Promise<string | undefined>;

beforeEach(() => {
  fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 * 1024 })]);
  fs.makeDir('RAM:Box');
  fs.writeFile('RAM:Box/Tracker.song', trackerSong);
  played = [];
  stopped = [];
  samples = new Map();
  shown = [];
  title = '';
  const windows = new ProgramWindows((spec, onEvent) => {
    shown = spec.content;
    title = spec.title;
    emit = onEvent;
    return { setContent: (content) => (shown = content), setTitle: () => {}, close: () => {} };
  });
  env = {
    fs,
    cwd: 'RAM:Box',
    print: () => {},
    input: async () => '',
    system: () => ({ output: '', ok: true }),
    windows,
    sound: {
      play: (notes, channel, delay = 0) => {
        // When the note sounds: so long after it was handed over.
        played.push({ channel, note: notes[0]!, at: performance.now() + delay, early: delay });
        return new Promise(() => {});
      },
      stop: (channel) => stopped.push(channel),
      setSample: (slot, sample) => {
        if (sample) samples.set(slot, sample);
      },
    },
  };
});

function start(args: string[] = []): void {
  over = new Promise((resolve) => {
    startProcess({ name: 'RAM:Box/Tracker.wasm', source: tracker, args, env, sandbox: nodeSandbox(), onExit: resolve });
  });
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Waited in vain for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const face = (): TrackerGadget => shown[0] as TrackerGadget;
const figure = (label: string): string | undefined => face().lcd.find((f) => f.label.trim() === label)?.value;
const opened = () => until(() => shown.length > 0, 'the window');

/** Sends an event and waits until the program has shown the window anew. */
async function send(event: WindowEvent): Promise<void> {
  const before = shown;
  emit(event);
  await until(() => shown !== before, 'the program to answer');
}
const key = (code: string, typed = code, shift = false) => send({ type: 'key', id: 't', key: typed, code, shift, values: {} });
const click = (id: string) => send({ type: 'click', id, values: {} });

async function close(): Promise<void> {
  emit({ type: 'close' });
  expect(await over).toBeUndefined();
}

describe('the tracker', () => {
  it('is what the system\'s own assembler makes of its text', () => {
    const { binary, messages } = assembleProgram('Tracker.wat', trackerSource);
    expect(messages).toBe('');
    expect(binary).toEqual(tracker);
  });

  it('opens its song in a window, with the cursor on the first row', async () => {
    start();
    await opened();
    expect(title).toBe('Tracker');
    expect(shown).toHaveLength(1);
    const t = face();
    expect(t.type).toBe('tracker');
    expect(t.rows).toHaveLength(13);
    expect(t.first).toBe(-6);
    expect(t.current).toBe(6);
    expect(t.rows.slice(0, 6)).toEqual(['', '', '', '', '', '']);
    expect(t.rows[6]).toBe('A-2 4 C30|--- 0 000|--- 0 000|--- 0 000');
    expect(t.cursor).toEqual({ row: 6, from: 0, to: 3 });
    expect(figure('LENGTH')).toBe('06');
    expect(figure('SPEED')).toBe('06');
    expect(t.status).toEqual(['STOPPED', 'Tracker.song', 'Loaded']);
    expect(t.scope).toHaveLength(16);
    await close();
  });

  it('calculates eight samples, four of them waves that repeat', async () => {
    start();
    await opened();
    expect([...samples.keys()].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect([...samples.values()].map((s) => s.loop)).toEqual([true, true, true, true, false, false, false, false]);
    expect(samples.get(0)!.data.length).toBe(64);
    expect(samples.get(0)!.rate).toBe(28160);
    // A square wave, a triangle that comes down and goes up, and drums that die away.
    expect([...samples.get(0)!.data.slice(30, 34)]).toEqual([90, 90, -90, -90]);
    expect([...samples.get(2)!.data.slice(0, 3)]).toEqual([112, 105, 98]);
    const loud = (data: Int8Array) => Math.max(...[...data].map(Math.abs));
    for (const slot of [4, 5, 6, 7]) {
      const data = samples.get(slot)!.data;
      expect(loud(data.slice(0, 200))).toBeGreaterThan(80);
      expect(loud(data.slice(-200))).toBeLessThan(8);
    }
    await close();
  });

  it('plays the song row by row on four channels, in time', async () => {
    start();
    await opened();
    // Position 2 holds the pattern in which all four channels begin together.
    await click('b');
    await click('b');
    expect(figure('POSITION')).toBe('02');
    expect(figure('PATTERN')).toBe('02');
    await key('Enter', 'Enter', true);
    await until(() => played.some((p) => p.channel === 3 && p.note.sample === 7), 'the hi-hat of row 2');
    // Its notes are out, but row 2 does not sound yet, and the window shows what sounds.
    expect(face().first + 6).toBeLessThan(2);
    expect(face().status[0]).toBe('SONG');

    const first = played.filter((p) => p.at - played[0]!.at < 50);
    expect(first.map((p) => p.channel)).toEqual([0, 1, 2, 3]);
    const [bass, arp, melody, kick] = first.map((p) => p.note);
    expect(bass).toMatchObject({ wave: 'sample', sample: 3, volume: 0.75, ms: 4000 });
    expect(bass!.freq).toBeCloseTo(110, 1); // A-2
    expect(arp).toMatchObject({ sample: 4, volume: 0.62 });
    expect(arp!.freq).toBeCloseTo(220, 1); // A-3
    expect(melody).toMatchObject({ sample: 2, volume: 1 });
    expect(melody!.freq).toBeCloseTo(659.26, 1); // E-5
    expect(kick).toMatchObject({ sample: 5, volume: 1, freq: 440 });

    // Row 2 sounds 240 milliseconds after row 0, two rows of six ticks, and that to a
    // few milliseconds, however late the program itself was: its notes are handed over
    // ahead of their time.
    const hat = played.find((p) => p.note.sample === 7)!;
    expect(hat.note.volume).toBeCloseTo(0.37, 2);
    expect(hat.early).toBeGreaterThan(40);
    expect(Math.abs(hat.at - played[0]!.at - 240)).toBeLessThan(8);

    // Every row is shown when it sounds, though the next is handed over before that.
    await until(() => face().first + 6 === 3, 'row 3 in the window');
    await key('Escape');
    expect(face().status[0]).toBe('STOPPED');
    expect(stopped).toContain(undefined);
    // The cursor is left on the row that sounded last, not on one that was still to come.
    expect(face().first + 6).toBeLessThanOrEqual(4);
    await close();
  });

  it('silences a channel at C00 and goes around in a pattern', async () => {
    const rows = [
      'C-3 1 000|--- 0 000|--- 0 000|--- 0 000',
      '--- 0 C00|--- 0 000|--- 0 000|--- 0 F01',
      'D-3 0 D00|--- 0 000|--- 0 000|--- 0 000',
    ];
    const text = trackerSong.slice(0, 136) + rows.join('\n') + '\n' + trackerSong.slice(136 + 120);
    fs.writeFile('RAM:Box/Loop.song', text);
    start(['Loop.song']);
    await opened();
    await key('Enter');
    await until(() => played.length >= 4, 'the pattern to begin again');
    expect(face().status[0]).toBe('PATTERN');
    // The channel is silenced by a rest that takes the note's place when its row is due.
    expect(played[1]).toMatchObject({ channel: 0, note: { freq: 0, ms: 1 } });
    played.splice(1, 1);
    // D-3 keeps the sample of the note before it; then effect D ends the pattern early.
    expect(played.slice(0, 3).map((p) => [p.note.sample, Math.round(p.note.freq)])).toEqual([[0, 131], [0, 147], [0, 131]]);
    // Effect F01 made the rows after it a single tick long.
    expect(played[2]!.at - played[1]!.at).toBeLessThan(100);
    await close();
  });

  it('writes notes and hex digits where the cursor is, and saves', async () => {
    fs.remove('RAM:Box/Tracker.song');
    start(['New.song']);
    await opened();
    expect(face().status).toEqual(['STOPPED', 'New.song', 'A new song']);
    expect(face().rows[6]).toBe(EMPTY);

    // Without edit mode a piano key only sounds.
    await key('KeyZ', 'y');
    expect(played).toHaveLength(1);
    expect(played[0]!.channel).toBe(0);
    expect(played[0]!.note.freq).toBeCloseTo(65.41, 1); // C-2
    expect(face().rows[6]).toBe(EMPTY);

    await key('Space', ' ');
    expect(face().status[0]).toBe('EDIT');
    await click('j'); // sample 2
    await key('KeyZ', 'y'); // by its place on the keyboard: C, whatever it types
    await key('KeyS', 's'); // C#
    await key('KeyQ', 'q'); // C, an octave up
    expect(face().first).toBe(-3);
    expect(face().rows.slice(3, 6)).toEqual([
      'C-2 2 000|--- 0 000|--- 0 000|--- 0 000',
      'C#2 2 000|--- 0 000|--- 0 000|--- 0 000',
      'C-3 2 000|--- 0 000|--- 0 000|--- 0 000',
    ]);

    // To the effect of the second channel's first row: C, 2, 0, each a row further down.
    await key('Home');
    for (let i = 0; i < 7; i++) await key('ArrowRight');
    expect(face().cursor).toEqual({ row: 6, from: 16, to: 17 });
    await key('KeyC', 'c');
    await key('ArrowUp');
    await key('ArrowRight');
    await key('Digit2', '2');
    await key('ArrowUp');
    await key('ArrowRight');
    await key('Digit0', '0');
    await key('ArrowUp');
    expect(face().rows[6]).toBe('C-2 2 000|--- 0 C20|--- 0 000|--- 0 000');
    // A key that is no hex digit writes nothing, and Delete empties the effect again.
    await key('KeyG', 'g');
    expect(face().rows[6]).toBe('C-2 2 000|--- 0 C20|--- 0 000|--- 0 000');
    await key('Delete');
    expect(face().rows[5]).toBe('C-2 2 000|--- 0 000|--- 0 000|--- 0 000');

    // A press on a row brings the cursor there.
    await send({ type: 'pick', id: 't', row: 8, cell: 3, values: {} });
    expect(face().first).toBe(-3);
    expect(face().cursor).toEqual({ row: 6, from: 20, to: 23 });

    await click('f'); // a song of two positions,
    await click('b');
    await click('d'); // the second playing pattern 1
    await click('W');
    expect(face().status[2]).toBe('Saved');
    const saved = fs.readFile('RAM:Box/New.song');
    expect(saved.length).toBe(136 + 2 * 2560);
    const lines = saved.split('\n');
    expect(lines[0]).toBe('SONG LEN 02 SPEED 06'.padEnd(39));
    expect(lines[1]!.slice(0, 8)).toBe('00 01 00');
    expect(lines.slice(2, 5)).toEqual([
      'C-2 2 000|--- 0 000|--- 0 000|--- 0 000',
      'C#2 2 000|--- 0 000|--- 0 000|--- 0 000',
      'C-3 2 000|--- 0 000|--- 0 000|--- 0 000',
    ]);
    await close();
  });

  it('opens any file without harm', async () => {
    fs.writeBytes('RAM:Box/Bad.song', Uint8Array.from({ length: 500 }, (_, i) => (i * 37) % 256));
    start(['Bad.song']);
    await opened();
    const t = face();
    expect(t.status[2]).toBe('Loaded');
    expect(Number.parseInt(figure('LENGTH')!, 16)).toBeGreaterThanOrEqual(1);
    for (const row of t.rows.slice(6)) expect(row).toMatch(/^[ -!#-\[\]-~]{9}(\|[ -!#-\[\]-~]{9}){3}$/);
    await key('Enter');
    await key('Escape');
    await close();
  });
});
