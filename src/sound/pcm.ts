import { MAX_SAMPLE_RATE, MIN_SAMPLE_RATE, SoundError, type Sample } from './tune';

/**
 * Recordings kept in files: 8-bit PCM, one value after the other, in the three forms the
 * system reads. The reading is done here, byte by byte, and never by the browser's own
 * decoders, so nothing but these simple forms can reach the sound system.
 *
 *   8SVX  the Amiga's own (IFF), signed values, not compressed
 *   WAV   8 bits, unsigned values; several channels are mixed into one
 *   raw   signed values and nothing else; the rate must be told
 */
export type PcmFormat = '8svx' | 'wav' | 'raw';

export interface Recording extends Sample {
  format: PcmFormat;
}

/** How much one recording may hold, and how long it may last. */
export const MAX_PCM_BYTES = 1024 * 1024;
export const MAX_PCM_SECONDS = 60;
/** The rate of raw values when none is told. */
export const DEFAULT_RAW_RATE = 8000;

const tagAt = (bytes: Uint8Array, at: number): string =>
  at + 4 <= bytes.length ? String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!) : '';

/** Which of the forms with a header the bytes are, or null. */
export function pcmFormat(bytes: Uint8Array): Exclude<PcmFormat, 'raw'> | null {
  if (tagAt(bytes, 0) === 'FORM' && tagAt(bytes, 8) === '8SVX') return '8svx';
  if (tagAt(bytes, 0) === 'RIFF' && tagAt(bytes, 8) === 'WAVE') return 'wav';
  return null;
}

/**
 * The chunks of an IFF or RIFF file behind its twelve bytes of header: a name, a length
 * (big-endian in IFF, little-endian in RIFF), the contents, and a byte to make it even. A
 * chunk that claims more than is there is cut off at the end of the file.
 */
function chunks(bytes: Uint8Array, littleEndian: boolean): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = new Map<string, Uint8Array>();
  for (let at = 12; at + 8 <= bytes.length; ) {
    const name = tagAt(bytes, at);
    const length = view.getUint32(at + 4, littleEndian);
    const start = at + 8;
    if (!found.has(name)) found.set(name, bytes.subarray(start, Math.min(bytes.length, start + length)));
    at = start + length + (length & 1);
  }
  return found;
}

function finished(data: Int8Array, rate: number, format: PcmFormat): Recording {
  if (!Number.isFinite(rate) || rate < MIN_SAMPLE_RATE || rate > MAX_SAMPLE_RATE) {
    throw new SoundError(`A rate of ${rate} cannot be played; it must be ${MIN_SAMPLE_RATE} to ${MAX_SAMPLE_RATE}`);
  }
  if (data.length === 0) throw new SoundError('The recording is empty');
  if (data.length > MAX_PCM_BYTES) throw new SoundError(`A recording holds at most ${MAX_PCM_BYTES / 1024}K`);
  if (data.length / rate > MAX_PCM_SECONDS) throw new SoundError(`A recording lasts at most ${MAX_PCM_SECONDS} seconds`);
  return { data, rate, loop: false, format };
}

function decode8svx(bytes: Uint8Array): Recording {
  const parts = chunks(bytes, false);
  const header = parts.get('VHDR');
  const body = parts.get('BODY');
  if (!header || header.length < 20 || !body) throw new SoundError('The 8SVX file is damaged');
  if (header[15] !== 0) throw new SoundError('The 8SVX file is compressed, which this system cannot read');
  const rate = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint16(12, false);
  return finished(new Int8Array(body), rate, '8svx');
}

function decodeWav(bytes: Uint8Array): Recording {
  const parts = chunks(bytes, true);
  const format = parts.get('fmt ');
  const body = parts.get('data');
  if (!format || format.length < 16 || !body) throw new SoundError('The WAV file is damaged');
  const view = new DataView(format.buffer, format.byteOffset, format.byteLength);
  const channels = view.getUint16(2, true);
  const bits = view.getUint16(14, true);
  if (view.getUint16(0, true) !== 1 || bits !== 8) {
    throw new SoundError('Only WAV files with 8-bit PCM can be played');
  }
  if (channels < 1 || channels > 8) throw new SoundError('The WAV file is damaged');
  // Unsigned values, 128 for silence; the channels of each moment become their mean.
  const data = new Int8Array(Math.floor(body.length / channels));
  for (let i = 0; i < data.length; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += body[i * channels + c]! - 128;
    data[i] = Math.round(sum / channels);
  }
  return finished(data, view.getUint32(4, true), 'wav');
}

/**
 * Reads a recording from the bytes of a file. Without `raw`, the bytes must be an 8SVX or a
 * WAV file; with it they are taken as signed values at the rate `raw.rate`, whatever they
 * are. What comes back is a copy. Throws SoundError for anything it cannot read.
 */
export function decodePcm(bytes: Uint8Array, raw?: { rate?: number }): Recording {
  if (raw) return finished(new Int8Array(bytes), raw.rate ?? DEFAULT_RAW_RATE, 'raw');
  const format = pcmFormat(bytes);
  if (format === '8svx') return decode8svx(bytes);
  if (format === 'wav') return decodeWav(bytes);
  throw new SoundError('Not an 8SVX or WAV file');
}

/** How long a recording lasts, in milliseconds. */
export const recordingLength = (sample: Sample): number => (sample.data.length / sample.rate) * 1000;

/** Writes a recording as an 8SVX file: one shot, not compressed, full volume. */
export function encode8svx(sample: Sample): Uint8Array {
  const length = sample.data.length;
  const padded = length + (length & 1);
  const bytes = new Uint8Array(12 + 8 + 20 + 8 + padded);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, name: string) => {
    for (let i = 0; i < 4; i++) bytes[at + i] = name.charCodeAt(i);
  };
  tag(0, 'FORM');
  view.setUint32(4, bytes.length - 8);
  tag(8, '8SVX');
  tag(12, 'VHDR');
  view.setUint32(16, 20);
  view.setUint32(20, length); // oneShotHiSamples; no repeat part
  view.setUint16(32, Math.round(sample.rate));
  view.setUint8(34, 1); // one octave
  view.setUint32(36, 0x10000); // volume: 1.0
  tag(40, 'BODY');
  view.setUint32(44, length);
  bytes.set(new Uint8Array(sample.data.buffer, sample.data.byteOffset, length), 48);
  return bytes;
}
