import type { AudioBackend, Voice } from './sound';
import type { Sample } from './tune';

/** Each of the four channels gets this share of full loudness, so that all four do not clip. */
const HEADROOM = 0.3;
/** Seconds a note takes to come in and to go out; without it every note clicks. */
const FADE = 0.004;
/** Web Audio must offer buffers of 8000 to 96000 values a second; slower samples are played slowed down. */
const MIN_BUFFER_RATE = 8000;

/**
 * Sound through the browser's Web Audio, in the page itself. This is the one place that
 * touches it.
 *
 * A browser lets no page make sound before the user has clicked or pressed a key, and
 * complains on the console about one that tries. So nothing is set up before that: until
 * then `ready()` is false and the sound system plays in silence.
 */
export function createWebAudio(target: Window & typeof globalThis = window): AudioBackend {
  const Context: typeof AudioContext | undefined = target.AudioContext;
  let context: AudioContext | undefined;
  let unlocked = target.navigator.userActivation?.hasBeenActive ?? false;
  let noise: AudioBuffer | undefined;
  const buffers = new WeakMap<Sample, AudioBuffer>();

  // A context that the browser put to sleep wakes up only from within a click or a key press.
  const wake = () => {
    unlocked = true;
    if (context?.state === 'suspended') context.resume().catch(() => {});
  };
  target.addEventListener('pointerdown', wake, true);
  target.addEventListener('keydown', wake, true);

  /** One random value for every value the context plays in a second. */
  const noiseBuffer = (ctx: AudioContext): AudioBuffer => {
    if (!noise) {
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return noise;
  };

  const sampleBuffer = (ctx: AudioContext, sample: Sample): AudioBuffer => {
    let buffer = buffers.get(sample);
    if (!buffer) {
      buffer = ctx.createBuffer(1, sample.data.length, Math.max(MIN_BUFFER_RATE, sample.rate));
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = sample.data[i]! / 128;
      buffers.set(sample, buffer);
    }
    return buffer;
  };

  return {
    ready: () => unlocked && Context !== undefined,

    start(voice: Voice): () => void {
      if (!Context) throw new Error('This browser has no Web Audio');
      const ctx = (context ??= new Context());
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      const out = ctx.createGain();
      out.gain.value = voice.volume * HEADROOM;
      out.connect(ctx.destination);
      const sources: AudioScheduledSourceNode[] = [];

      // Everything is set on the audio clock, which no busy page holds up.
      const now = ctx.currentTime + 0.02;
      let at = now + (voice.delay ?? 0) / 1000;
      for (const note of voice.notes) {
        const seconds = note.ms / 1000;
        const start = at;
        at += seconds;
        if (note.freq === 0 || note.volume === 0) continue;

        let source: AudioScheduledSourceNode;
        if (note.wave === 'noise' || note.wave === 'sample') {
          const player = ctx.createBufferSource();
          if (note.wave === 'noise') {
            player.buffer = noiseBuffer(ctx);
            player.loop = true;
            player.playbackRate.value = note.freq / ctx.sampleRate;
          } else {
            const sample = voice.samples.get(note.sample ?? -1);
            if (!sample) continue;
            player.buffer = sampleBuffer(ctx, sample);
            player.loop = sample.loop;
            player.playbackRate.value = (sample.rate / player.buffer.sampleRate) * (note.freq / 440);
          }
          source = player;
        } else {
          const oscillator = ctx.createOscillator();
          oscillator.type = note.wave;
          oscillator.frequency.value = note.freq;
          source = oscillator;
        }

        const fade = Math.min(FADE, seconds / 2);
        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(0, start);
        envelope.gain.linearRampToValueAtTime(note.volume, start + fade);
        envelope.gain.setValueAtTime(note.volume, start + seconds - fade);
        envelope.gain.linearRampToValueAtTime(0, start + seconds);
        source.connect(envelope).connect(out);
        source.start(start);
        source.stop(start + seconds);
        sources.push(source);
      }

      // When the last note is over, nothing of the tune is left connected.
      sources.at(-1)?.addEventListener('ended', () => out.disconnect());
      return (after = 0) => {
        // Later: counted from the same moment as the tune that takes this one's place.
        const end = after > 0 ? now + after / 1000 : 0;
        if (end === 0) out.disconnect();
        else {
          out.gain.setValueAtTime(out.gain.value, Math.max(now, end - FADE));
          out.gain.linearRampToValueAtTime(0, end);
        }
        for (const source of sources) {
          try {
            source.stop(end);
          } catch {
            // Over already.
          }
        }
      };
    },
  };
}
