export {
  decodePcm,
  DEFAULT_RAW_RATE,
  encode8svx,
  MAX_PCM_BYTES,
  MAX_PCM_SECONDS,
  pcmFormat,
  recordingLength,
  type PcmFormat,
  type Recording,
} from './pcm';
export { Sound, SOUND_KEY, type AudioBackend, type PlayOptions, type SoundClient, type SoundOptions, type Voice } from './sound';
export {
  CHANNELS,
  checkChannel,
  checkSample,
  checkSlot,
  checkStart,
  checkTune,
  MAX_NOTES,
  MAX_NOTE_MS,
  MAX_SAMPLE_BYTES,
  MAX_TUNE_MS,
  noteFrequency,
  parseTune,
  SAMPLE_SLOTS,
  SoundError,
  tuneLength,
  WAVES,
  type Note,
  type Sample,
  type Wave,
} from './tune';
export { createWebAudio } from './web-audio';
