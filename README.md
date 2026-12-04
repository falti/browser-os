# Browser OS

A sandbox operating system like Commodore Amiga Workbench that lives in the browser.

## Programs

Programs are JavaScript or WebAssembly, and both run in the same sandbox: a worker inside a frame that can reach nothing but the system calls of Browser OS.

```
run Projects/Hello.js
run Projects/Hello.wasm
run Projects/Count.wasm ReadMe
```

A WebAssembly program is a WASI module (`wasi_snapshot_preview1`). The ones that come with the system are written in AssemblyScript in `userland/programs/`; after changing them, run `npm run build:userland`. Running them needs a browser with JavaScript Promise Integration, such as a current Chrome or Edge.

The system also holds an AssemblyScript compiler, so a program can be written, compiled and run without leaving it:

```
ed Projects/Hello.ts
compile Projects/Hello.ts
run Projects/Hello.wasm
```

`compile <source.ts> [to <program>]` writes the `.wasm` file beside the source unless told otherwise. A program imports the system library as `"sys"` (`import { println, args } from "sys";`). The compiler is about 3 MB to download and is loaded the first time it is used.

There is an assembler too, for WebAssembly's own text format (WAT). `Projects/Greet.wat` is a commented example:

```
assemble Projects/Greet.wat
run Projects/Greet.wasm
```

The text editor colours JavaScript, TypeScript and WebAssembly text (`.js`, `.ts`, `.wat`): comments, strings, numbers, keywords and types, and in WebAssembly text also instructions and `$names`.

And a hex editor for the bytes of any file: `hex Projects/Greet.wasm`, or Edit Bytes in the Icons menu. A file that is not text opens in it by double click. Typing overwrites, in hexadecimal on the left and as characters on the right; the Insert checkbox makes it insert, and Ctrl+S or Cmd+S saves. When the file is a WebAssembly program, a listing below the bytes shows what they mean, down to each instruction (`local.get 0`, `i32.add`, `call 3  ;; fd_write`): move through the bytes and the listing follows, choose a line and the cursor jumps to its bytes, change a byte and the listing is read again.

## Sound

Browser OS has four sound channels, as the Amiga had. In a Shell:

```
beep
play C4 E4 G4 C5:400
play triangle len:120 C5 E5 G5 -:60 noise 8000:80
play Projects/Jingle.tune
sound off
sound 50
```

A tune is text: notes by name (`C4`, `F#3`, `Bb5`) or in Hertz, `-` for a rest, and behind a colon the length in milliseconds. `square`, `triangle`, `sawtooth`, `sine` and `noise` set the sound of the notes that follow, `len:` their length, `vol:` their volume in percent. `sound` switches it on and off, ends all tunes (`sound stop`) or sets the volume; the Workbench menu has the switch too, and a requester that reports an error beeps.

Programs make sound the same way, as data: `await sound.play('C4 E4 G4', channel)` in JavaScript, `playTune("C4 E4 G4")` from `"sys"` in AssemblyScript. A program can also hand over short samples (up to 64 KB of signed 8-bit values each, eight a program) and play notes with them. `run Projects/Tune.js` shows all of it; Edit in the Icons menu opens its text. A program cannot play a sound file or anything from the network, and its sound ends when it does.

Recordings play too, as long as they are 8-bit PCM: the Amiga's 8SVX files, WAV files (8 bits; stereo is mixed into one channel), and bare signed values from any file when you say so. A double click on a `.8svx`, `.iff` or `.wav` file plays it.

```
play Projects/Chime.8svx
play Voice.wav
play Dump.bin raw 11025
```

A recording may hold up to 1 MB and last up to 60 seconds. The files are read by Browser OS itself, never by the browser's own decoders, so nothing else (MP3, 16-bit WAV, compressed 8SVX) plays.

The browser allows no sound before the first click or key press; until then tunes play in silence. Not built yet: effects and envelopes, stereo, MOD files, a volume gadget. Safari was not tried.
