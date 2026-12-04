import { MemoryBackend, type StorageBackend } from '../storage/backend';
import type { SysLog } from '../syslog';
import { CHANNELS, SoundError, tuneLength, type Note, type Sample } from './tune';

/** One tune as it is handed to what really makes the sound. */
export interface Voice {
  notes: Note[];
  /** The system's volume, 0 to 1. */
  volume: number;
  /** The samples the notes may name. */
  samples: ReadonlyMap<number, Sample>;
  /** Milliseconds from now at which the tune begins; none means at once. */
  delay?: number;
}

/** What really makes sound: Web Audio in the browser (web-audio.ts), a fake in the tests. */
export interface AudioBackend {
  /** False while audio cannot start, as in a browser before the first click or key press. */
  ready(): boolean;
  /**
   * Starts a tune, at once or after the voice's delay, and returns what ends it early: at
   * once, or `after` milliseconds from then. A tune that takes another's place after a delay
   * ends the other with the same number, so that the one stops as the other begins.
   */
  start(voice: Voice): (after?: number) => void;
}

export interface SoundOptions {
  /** Without one, everything works and nothing is heard. */
  backend?: AudioBackend;
  /** Where the switch and the volume are kept; by default they are forgotten with the page. */
  store?: StorageBackend;
  log?: SysLog;
}

export interface PlayOptions {
  /** 0 to 3; a tune takes the place of the one that plays on its channel. */
  channel?: number;
  /** Who plays, for the log. */
  owner?: string;
  samples?: ReadonlyMap<number, Sample>;
  /**
   * Milliseconds from now at which the tune begins. Until then the tune before it on the
   * channel goes on. This is how a program keeps time: it hands a note over ahead of the
   * moment it is due, and what the page is busy with in between does not delay the sound.
   */
  delay?: number;
}

/** Sound as one program has it: its own samples, and its tunes end with it. */
export interface SoundClient {
  play(notes: Note[], channel: number, delay?: number): Promise<void>;
  /** Ends this program's tune on one channel, or on all. */
  stop(channel?: number): void;
  /** Keeps a sample under a number for later notes; null forgets it. */
  setSample(slot: number, sample: Sample | null): void;
  /** Ends this program's tunes and forgets its samples. */
  dispose(): void;
}

interface Playing {
  owner: string;
  /** Ends the sound itself, now or after so many milliseconds; the tune still takes its time. */
  silence(after?: number): void;
  /** Ends, at once, the tune this one took the place of, if that one is still to be heard. */
  before?: () => void;
  timer: ReturnType<typeof setTimeout>;
  done(): void;
}

/** Where the switch and the volume are kept. The prefix makes a factory reset remove it. */
export const SOUND_KEY = 'bos:sound';

const BEEP: Note[] = [{ wave: 'square', freq: 880, ms: 120, volume: 0.6 }];
const NO_SAMPLES: ReadonlyMap<number, Sample> = new Map();

/**
 * The sound system: four channels, each playing at most one tune, a switch and a volume.
 * It knows nothing of the browser; what makes the sound is the backend it is given.
 *
 * A tune takes its time whether it is heard or not: `play` resolves when the tune is over,
 * also with the sound switched off or no backend, so that a program behaves the same.
 */
export class Sound {
  private readonly backend: AudioBackend | undefined;
  private readonly store: StorageBackend;
  private readonly log: SysLog | undefined;
  private readonly channels: (Playing | undefined)[] = new Array(CHANNELS).fill(undefined);

  constructor(options: SoundOptions = {}) {
    this.backend = options.backend;
    this.store = options.store ?? new MemoryBackend();
    this.log = options.log;
  }

  /** Read anew each time, so that tabs sharing the store agree. Unreadable data counts as none. */
  private settings(): { on: boolean; volume: number } {
    try {
      const kept: unknown = JSON.parse(this.store.get(SOUND_KEY) ?? 'null');
      if (typeof kept === 'object' && kept !== null) {
        const { on, volume } = kept as Record<string, unknown>;
        return {
          on: on !== false,
          volume: typeof volume === 'number' && volume >= 0 && volume <= 100 ? Math.round(volume) : 100,
        };
      }
    } catch {
      // Not JSON: as good as nothing kept.
    }
    return { on: true, volume: 100 };
  }

  private keep(settings: { on: boolean; volume: number }): void {
    try {
      this.store.set(SOUND_KEY, JSON.stringify(settings));
    } catch {
      this.log?.warn('sound', 'The sound settings could not be kept');
    }
  }

  get on(): boolean {
    return this.settings().on;
  }

  /** 0 to 100. */
  get volume(): number {
    return this.settings().volume;
  }

  /** Switches the sound on or off. Tunes that play go on in silence. */
  setOn(on: boolean): void {
    this.keep({ ...this.settings(), on });
    this.log?.info('sound', `Sound ${on ? 'on' : 'off'}`);
    if (!on) for (const playing of this.channels) playing?.silence();
  }

  /** Sets the volume, 0 to 100. It holds for tunes that start from now on. */
  setVolume(volume: number): void {
    if (!Number.isFinite(volume) || volume < 0 || volume > 100) throw new SoundError('The volume is 0 to 100');
    this.keep({ ...this.settings(), volume: Math.round(volume) });
    this.log?.info('sound', `Volume ${Math.round(volume)}`);
  }

  /**
   * Plays a tune that has been checked already (see tune.ts). The promise is fulfilled when
   * the tune is over, or was ended by `stop` or by another tune on its channel.
   */
  play(notes: Note[], options: PlayOptions = {}): Promise<void> {
    const { channel = 0, owner = 'system', samples = NO_SAMPLES } = options;
    const delay = Math.max(0, options.delay ?? 0);
    if (!Number.isInteger(channel) || channel < 0 || channel >= CHANNELS) {
      throw new SoundError(`A channel is numbered 0 to ${CHANNELS - 1}`);
    }
    for (const note of notes) {
      if (note.wave === 'sample' && (note.sample === undefined || !samples.has(note.sample))) {
        throw new SoundError(`There is no sample ${note.sample ?? ''}`.trimEnd());
      }
    }
    // The tune before this one sounds on until this one begins.
    const before = this.channels[channel];
    this.end(channel, delay);
    const ms = tuneLength(notes);
    if (ms === 0) return Promise.resolve();

    const { on, volume } = this.settings();
    let silence = (_after?: number) => {};
    let heard = 'played';
    if (!on) heard = 'not heard: sound is off';
    else if (!this.backend) heard = 'not heard: no audio';
    else if (!this.backend.ready()) heard = 'not heard: the browser waits for a click or a key first';
    else {
      try {
        const stop = this.backend.start({ notes, volume: volume / 100, samples, ...(delay > 0 ? { delay } : {}) });
        let stopped = false;
        silence = (after = 0) => {
          // Ending at once still counts after an ending that was set for later.
          if (stopped && after > 0) return;
          stopped = true;
          try {
            stop(after);
          } catch (e) {
            this.log?.warn('sound', `Could not stop: ${e instanceof Error ? e.message : e}`);
          }
        };
      } catch (e) {
        heard = 'not heard';
        this.log?.warn('sound', `Could not play: ${e instanceof Error ? e.message : e}`);
      }
    }
    this.log?.debug('sound', `${owner}: ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}, ${Math.round(ms)} ms, channel ${channel}${delay > 0 ? ` in ${Math.round(delay)} ms` : ''}, ${heard}`);

    return new Promise((resolve) => {
      const playing: Playing = {
        owner,
        silence: (after) => silence(after),
        timer: setTimeout(() => this.end(channel), delay + ms),
        done: resolve,
      };
      if (delay > 0 && before) playing.before = () => before.silence();
      this.channels[channel] = playing;
    });
  }

  /** Ends the tune on a channel: at once, or its sound only `after` milliseconds from now. */
  private end(channel: number, after = 0): void {
    const playing = this.channels[channel];
    if (!playing) return;
    this.channels[channel] = undefined;
    clearTimeout(playing.timer);
    if (after === 0) playing.before?.();
    playing.silence(after);
    playing.done();
  }

  /** Ends the tune on one channel, or on all; with `owner`, only tunes of that owner. */
  stop(channel?: number, owner?: string): void {
    for (let c = 0; c < CHANNELS; c++) {
      if (channel !== undefined && channel !== c) continue;
      if (owner !== undefined && this.channels[c]?.owner !== owner) continue;
      this.end(c);
    }
  }

  /**
   * Plays a recording once, as it was recorded (see pcm.ts for those kept in files). It
   * takes a channel like a tune, and the promise is fulfilled when it is over or was ended.
   */
  playSample(sample: Sample, options: Omit<PlayOptions, 'samples'> = {}): Promise<void> {
    const ms = (sample.data.length / sample.rate) * 1000;
    const note: Note = { wave: 'sample', freq: 440, ms, volume: 1, sample: 0 };
    return this.play([note], { ...options, samples: new Map([[0, { ...sample, loop: false }]]) });
  }

  /** How many channels play just now. */
  get playing(): number {
    return this.channels.filter(Boolean).length;
  }

  /** The system's beep, on the last channel, where it is least in the way of a tune. */
  beep(): void {
    void this.play(BEEP, { channel: CHANNELS - 1, owner: 'beep' });
  }

  /** Sound for one program. `name` shows in the log. */
  client(name: string): SoundClient {
    const samples = new Map<number, Sample>();
    // Two runs of one program are two owners.
    const owner = `${name}#${++this.clients}`;
    return {
      play: (notes, channel, delay) => this.play(notes, { channel, owner, samples, delay }),
      stop: (channel) => this.stop(channel, owner),
      setSample: (slot, sample) => {
        if (sample) samples.set(slot, sample);
        else samples.delete(slot);
      },
      dispose: () => {
        this.stop(undefined, owner);
        samples.clear();
      },
    };
  }

  private clients = 0;
}
