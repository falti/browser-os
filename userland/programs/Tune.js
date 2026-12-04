// A program that makes sound. Start it with a double click, or in a Shell:
//   run Tune.js                 plays the tune below
//   run Tune.js C4 E4 G4:400    plays the notes you name
//
// A program describes sound as data, like everything else. A tune is text, word by word:
//   C4  C#4:400  440:100  -:200   a note by name or in Hertz, or a rest; behind the
//                                 colon its length in milliseconds
//   square triangle sawtooth sine noise sample0   the sound of the notes that follow
//   len:150  vol:50               the length of notes that name none; the volume in percent
// or a list of notes:  [{ note: 'C4', ms: 200, wave: 'sine', volume: 0.5 }, { freq: 440 }]
//
//   await sound.play(tune, channel)    plays and waits until the tune is over
//   await sound.start(tune, channel)   plays and goes on at once
//   await sound.stop(channel)          ends a channel, or all of them
//   await sound.beep()
//   await sound.sample(number, bytes, { rate, loop })   see below
// There are four channels, 0 to 3. A tune takes the place of the one that plays on its
// channel, and the sound ends when the program does.

if (args.length > 0) {
  await sound.play(args.join(' '));
} else {
  const melody = 'square vol:50 len:250 E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4:375 D4:125 D4:500';
  const bass = 'triangle len:500 C3 G3 C3 G3 C3 G3 G2 G2';

  // A sample is a short recording: up to 65536 signed bytes, kept under a number from 0
  // to 7. This one is made here, noise that dies away: a drum. A sample sounds as recorded
  // at A4, an octave higher at A5.
  const drum = new Int8Array(1600);
  for (let i = 0; i < drum.length; i++) {
    drum[i] = (Math.random() * 2 - 1) * 127 * (1 - i / drum.length) ** 2;
  }
  await sound.sample(0, drum, { rate: 8000 });
  const beat = 'sample0 len:500 A4 A4 A4 A4 A4 A4 A4:250 A5:250 A4';

  print('Playing the "Ode to Joy" on three channels. Ctrl+C stops it.');
  await sound.start(bass, 1);
  await sound.start(beat, 2);
  await sound.play(melody, 0);
}
