/**
 * What sound is made of: tunes, which are lists of notes, and samples, which are short
 * recordings a note can be played with. All of it is plain data, and everything that comes
 * from outside (a Shell line, a file, a program in its sandbox) goes through the checks here
 * before any of it is played.
 */

/** A failure the maker of a sound caused: a tune that cannot be read, a limit that was passed. */
export class SoundError extends Error {
  readonly code = 'bad-sound';

  constructor(message: string) {
    super(message);
    this.name = 'SoundError';
  }
}

export const WAVES = ['square', 'triangle', 'sawtooth', 'sine', 'noise', 'sample'] as const;
export type Wave = (typeof WAVES)[number];

export interface Note {
  wave: Wave;
  /**
   * Hertz; 0 is a rest. For `noise` it is how many random values come in a second (high
   * numbers hiss, low ones rumble). A sample sounds as recorded at 440 Hz (A4), an octave
   * higher at 880, and so on.
   */
  freq: number;
  /** How long the note lasts, in milliseconds. */
  ms: number;
  /** 0 to 1. */
  volume: number;
  /** Which of the owner's samples a `sample` note is played with. */
  sample?: number;
}

/** A short recording: signed 8-bit values, one channel, as on the Amiga. */
export interface Sample {
  data: Int8Array;
  /** Values per second at which it sounds as recorded. */
  rate: number;
  /** Whether it starts again at its end for as long as the note lasts. */
  loop: boolean;
}

/** The limits on what one caller may ask for. */
export const MAX_NOTES = 256;
export const MAX_NOTE_MS = 10_000;
export const MAX_TUNE_MS = 60_000;
export const MAX_TUNE_TEXT = 8192;
export const MIN_FREQ = 20;
export const MAX_FREQ = 20_000;
export const CHANNELS = 4;
export const SAMPLE_SLOTS = 8;
export const MAX_SAMPLE_BYTES = 64 * 1024;
export const MIN_SAMPLE_RATE = 1000;
export const MAX_SAMPLE_RATE = 48_000;
/** How far ahead a tune may be set to start, in milliseconds. */
export const MAX_DELAY_MS = 2000;

const DEFAULT_MS = 200;

const SEMITONES: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11, h: 11 };

/** The frequency of a note by name ("A4", "C#5", "Eb3"; "H" is the German B), or null. */
export function noteFrequency(name: string): number | null {
  const match = /^([a-h])([#b]?)(\d)$/i.exec(name);
  if (!match) return null;
  const accidental = match[2] === '#' ? 1 : match[2] === '' ? 0 : -1;
  const semitone = SEMITONES[match[1]!.toLowerCase()]! + accidental + (Number(match[3]) + 1) * 12;
  return 440 * 2 ** ((semitone - 69) / 12);
}

const number = (value: unknown, what: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new SoundError(`${what} must be a number`);
  return value;
};

const frequency = (value: number): number => {
  if (value !== 0 && (value < MIN_FREQ || value > MAX_FREQ)) {
    throw new SoundError(`${value}: A frequency must be 0 (a rest) or ${MIN_FREQ} to ${MAX_FREQ} Hz`);
  }
  return value;
};

const duration = (value: number): number => {
  if (value < 1 || value > MAX_NOTE_MS) throw new SoundError(`${value}: A note lasts 1 to ${MAX_NOTE_MS} milliseconds`);
  return value;
};

const slot = (value: unknown): number => {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) >= SAMPLE_SLOTS) {
    throw new SoundError(`A sample is numbered 0 to ${SAMPLE_SLOTS - 1}`);
  }
  return value as number;
};

/** How long a tune lasts, in milliseconds. */
export const tuneLength = (notes: Note[]): number => notes.reduce((sum, note) => sum + note.ms, 0);

const finished = (notes: Note[]): Note[] => {
  if (notes.length > MAX_NOTES) throw new SoundError(`A tune has at most ${MAX_NOTES} notes`);
  if (tuneLength(notes) > MAX_TUNE_MS) throw new SoundError(`A tune lasts at most ${MAX_TUNE_MS / 1000} seconds`);
  return notes;
};

/**
 * Reads a tune written as text. Words are separated by blanks or line ends, and a semicolon
 * starts a comment that runs to the end of its line:
 *
 *   C4  C#4:400  440:100  -:200     a note by name or in Hertz, or a rest; behind the colon
 *                                   its length in milliseconds
 *   square triangle sawtooth sine noise sample3
 *                                   the sound of the notes that follow
 *   len:150  vol:50                 the length of notes that name none; the volume in percent
 */
export function parseTune(text: string): Note[] {
  if (text.length > MAX_TUNE_TEXT) throw new SoundError(`A tune is at most ${MAX_TUNE_TEXT} characters long`);
  const notes: Note[] = [];
  let wave: Wave = 'square';
  let sample: number | undefined;
  let ms = DEFAULT_MS;
  let volume = 1;

  for (const word of text.replace(/;[^\n]*/g, ' ').split(/\s+/)) {
    if (word === '') continue;
    const lower = word.toLowerCase();
    const sampleWord = /^sample(\d+)$/.exec(lower);
    if (sampleWord) {
      wave = 'sample';
      sample = slot(Number(sampleWord[1]));
      continue;
    }
    if (lower !== 'sample' && (WAVES as readonly string[]).includes(lower)) {
      wave = lower as Wave;
      sample = undefined;
      continue;
    }
    const [head, tail, ...rest] = lower.split(':') as [string, string?, ...string[]];
    const amount = tail !== undefined && /^\d+(\.\d+)?$/.test(tail) ? Number(tail) : null;
    if (rest.length > 0 || (tail !== undefined && amount === null)) throw new SoundError(`${word}: Not a note`);
    if (head === 'len' || head === 'vol') {
      if (amount === null) throw new SoundError(`${word}: A number is missing`);
      if (head === 'len') ms = duration(amount);
      else if (amount > 100) throw new SoundError(`${word}: The volume is 0 to 100`);
      else volume = amount / 100;
      continue;
    }
    const freq = head === '-' ? 0 : /^\d+(\.\d+)?$/.test(head) ? Number(head) : noteFrequency(head);
    if (freq === null) throw new SoundError(`${word}: Not a note`);
    const note: Note = { wave, freq: frequency(freq), ms: amount === null ? ms : duration(amount), volume };
    if (sample !== undefined) note.sample = sample;
    notes.push(note);
    if (notes.length > MAX_NOTES) break;
  }
  return finished(notes);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/**
 * Checks a tune that came from a program: either text as for parseTune, or a list of notes
 * `{ note: 'C4' | freq: 440, ms, wave, volume, sample }`, where all but the pitch may be left
 * out and a note without pitch is a rest. What comes back is made here and holds nothing
 * but the known fields.
 */
export function checkTune(value: unknown): Note[] {
  if (typeof value === 'string') return parseTune(value);
  if (!Array.isArray(value)) throw new SoundError('A tune must be text or a list of notes');
  if (value.length > MAX_NOTES) throw new SoundError(`A tune has at most ${MAX_NOTES} notes`);
  const notes = value.map((item: unknown): Note => {
    if (!isRecord(item)) throw new SoundError('A note must be an object');
    let freq = 0;
    if (item.note !== undefined) {
      const named = typeof item.note === 'string' && item.note.length < 8 ? (item.note === '-' ? 0 : noteFrequency(item.note)) : null;
      if (named === null) throw new SoundError(`${String(item.note).slice(0, 20)}: Not a note`);
      freq = named;
    } else if (item.freq !== undefined) {
      freq = frequency(number(item.freq, 'freq'));
    }
    const wave = item.wave === undefined ? (item.sample === undefined ? 'square' : 'sample') : item.wave;
    if (typeof wave !== 'string' || !(WAVES as readonly string[]).includes(wave)) {
      throw new SoundError(`wave must be one of ${WAVES.join(', ')}`);
    }
    const volume = item.volume === undefined ? 1 : number(item.volume, 'volume');
    if (volume < 0 || volume > 1) throw new SoundError('volume must be 0 to 1');
    const note: Note = {
      wave: wave as Wave,
      freq,
      ms: item.ms === undefined ? DEFAULT_MS : duration(number(item.ms, 'ms')),
      volume,
    };
    if (wave === 'sample') note.sample = slot(item.sample);
    return note;
  });
  return finished(notes);
}

/** Checks the number of a channel; none means the first. */
export function checkChannel(value: unknown): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) >= CHANNELS) {
    throw new SoundError(`A channel is numbered 0 to ${CHANNELS - 1}`);
  }
  return value as number;
}

export const checkSlot = slot;

/**
 * Checks the moment a tune is to start, given as the time of day in milliseconds (what
 * `Date.now()` tells, in a program as in the page), and returns how long that is from `now`:
 * nothing for a moment that is past or not named, and never more than MAX_DELAY_MS.
 */
export function checkStart(at: unknown, now: number): number {
  if (at === undefined || at === null) return 0;
  return Math.min(MAX_DELAY_MS, Math.max(0, number(at, 'at') - now));
}

/**
 * Checks a sample that came from a program: bytes read as signed 8-bit values, and the rate
 * they were recorded at. The test is by tag and not by `instanceof`, because the bytes may
 * have been made in another realm; what comes back is a fresh copy.
 */
export function checkSample(data: unknown, rate: unknown, loop: unknown): Sample {
  const tag = Object.prototype.toString.call(data);
  if (!ArrayBuffer.isView(data) || (tag !== '[object Uint8Array]' && tag !== '[object Int8Array]')) {
    throw new SoundError('A sample must be a Uint8Array or an Int8Array');
  }
  if (data.byteLength === 0 || data.byteLength > MAX_SAMPLE_BYTES) {
    throw new SoundError(`A sample holds 1 to ${MAX_SAMPLE_BYTES} bytes`);
  }
  const perSecond = number(rate, 'rate');
  if (perSecond < MIN_SAMPLE_RATE || perSecond > MAX_SAMPLE_RATE) {
    throw new SoundError(`The rate of a sample is ${MIN_SAMPLE_RATE} to ${MAX_SAMPLE_RATE}`);
  }
  if (loop !== undefined && typeof loop !== 'boolean') throw new SoundError('loop must be true or false');
  const copy = new Int8Array(data.byteLength);
  copy.set(new Int8Array(data.buffer, data.byteOffset, data.byteLength));
  return { data: copy, rate: perSecond, loop: loop === true };
}
