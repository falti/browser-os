# Browser OS

A sandbox operating system like Commodore Amiga Workbench that lives in the browser.

**Try it live: https://falti.github.io/browser-os/** (published from `main` by a GitHub Action; everything is kept in your own browser).

![The desktop: disk icons, a drawer window and a Shell](docs/screenshots/desktop.png)

| | |
|---|---|
| ![The text editor with a TypeScript source in colours, and the Shell compiling and running it](docs/screenshots/editor.png) | ![The hex editor on a WebAssembly program, with the listing of its instructions below the bytes](docs/screenshots/hex-editor.png) |
| Write a program, compile it and run it, all inside the system. | The hex editor shows what the bytes of a program mean. |
| ![The Tracker playing a song on four channels](docs/screenshots/tracker.png) | ![A Shell where the language model answers with the commands copy and makedir, and the Chat window with a haiku about floppy disks](docs/screenshots/ai-chat.png) |
| A four-channel music tracker, written by hand in WebAssembly text. | A small language model on your own computer, in the Shell and in a chat. |

## Machines

One browser can run several separate machines, each with its own disks, windows and settings. Add `?machine=<name>` to the address (for example `?machine=lab`) to start another one; without it you get the machine `default`. A machine keeps its disks in the browser's IndexedDB and runs in one tab at a time: open it in a second tab and that tab offers, in a requester, to start another machine instead (with a name it suggests and you can change), or starts by itself once the first tab is closed. Reset to Factory Defaults resets only the machine it is chosen on. Versions before this one kept the disks in localStorage; the machine `default` takes them over the first time it starts.

**Machines...** in the Workbench menu opens the hypervisor (`?hypervisor`): every machine of this browser in a list, whether it runs and how much it keeps, and buttons to open one in a new tab or in a window right there (several side by side; a double click opens too, and on a machine that runs it shows where: its window comes to the front, its tab is switched to, or, for a tab the hypervisor did not open, that tab's title blinks so you can find it), make a new one, clone, rename, export to a file, import from one, or delete. A machine that runs cannot be renamed or deleted; one exported while it runs is saved as far as it was written. An exported file is a whole machine: disks, windows and settings, ready to import here or in another browser. The language models you installed are shared by all machines, and a factory reset keeps those another machine still uses.

### Network

The machines of one browser are on a network together. In a Shell:

```
net               this machine's name, its links and its open ports
ping lab          four packets to lab and back, with the time each took
ping *            which machines are there
talk lab          type lines to lab and read its answers; run "talk default" on lab too
```

`talk` ends with Ctrl+C. A machine that is not talking says so, and so does a name no machine answers to. Packets carry text only.

Between the tabs of this browser nothing leaves your computer. To reach a machine in another browser, on this computer or another, choose **Connect...** in the Workbench menu. One side presses Invite and Make Invitation and sends the code to the other side by any means (chat, mail); the other side chooses Join, pastes it, presses Answer and sends its answer back; pasted on the first side, it connects the two over WebRTC, directly from browser to browser. After that `ping`, `talk` and `net` work across it as within one browser, and Disconnect ends it. No server of ours is involved. Without help the two browsers find each other only on the same network; the checkbox for Google's public STUN server gets through most home routers, but tells Google your address. There is no relay server, so some company networks cannot be crossed. The two machines must have different names, and a connection reaches only the machine at its other end, not the other machines of that browser. Connections end when the window's machine is reloaded or closed.

## Shell pipelines

Commands can be joined with `|`, and what flows between them is JSON values rather than text. `dir`, `list`, `stat`, `info`, `ps` and `syslog` hand on a record for each file, disk, process or log entry; other commands hand on their lines as strings. At the end of the line the values are shown the way the command shows them alone, so `list` looks as it always did.

```
list | where { size > 1000 } | sort -r size        big files, largest first, shown as list shows them
list | select name, size | first 3                 a table of two fields
list | group { name.split(".").at(-1) }            how many files of each ending
list | measure size                                count, sum, average, min and max
type Notes.txt | where { $_.includes("todo") }     the lines of a file that hold a word
ps | where { kind == "wasm" } | each { pid }       the numbers of the running WebAssembly programs
list | tojson > Files.json                         the records as JSON, kept in a file
fromjson Files.json                                read back, shown as a table
```

The filters are `where`, `each`, `select`, `sort` (`-r` for the other way round), `first`, `last`, `count`, `group` and `measure`. What stands in `{ }` is an expression in the style of JavaScript: `$_` is the value at hand, a bare name is a field of it (`size` is `$_.size`), and there are the usual operators, `? :`, template strings, arrow functions (`tags.some(t => t == "x")`), the common methods of text and arrays, `Math`, `JSON`, `Object.keys` and three helpers: `like(name, "*.txt")` matches like AmigaDOS (`*` and `?`, case aside), `now()` is the time and `date(ms)` words one. It is evaluated by Browser OS itself, never by the browser's `eval`, and it differs from JavaScript where JavaScript surprises: `==` compares strictly and looks inside arrays and records, a missing field is `null`, and arithmetic on what is not a number is an error.

A program can be a stage of a pipeline too: the line waits for it there and goes on with the values it wrote. In JavaScript `await pipe.read()` gives the next value handed in (`undefined` at the end), `await pipe.readAll()` all of them, and `await pipe.write(...values)` hands values on; values are JSON data only. In AssemblyScript `readValue()` and `writeValue(json)` from `"sys"` do the same with JSON text.

```
list | run Big.js | sort -r kb
```

```js
// Big.js: the files over 500 bytes, in kilobytes
for (let f = await pipe.read(); f !== undefined; f = await pipe.read()) {
  if (f.size > 500) await pipe.write({ name: f.name, kb: Math.round(f.size / 1024) });
}
```

What a program at the end of a line writes is shown when it has ended, or written to the file of `>`. The other commands that run on after the line (`compile`, `ask`, `do`, `ping`, `talk`, `execute`) cannot be part of a pipeline.

### Scripts

The same language has statements too, and Shell commands are statements among them. A typed line that begins with `let`, `const`, `if`, `for`, `while`, `function`, a variable, an assignment or a call is code; anything else is a command line as before. Variables typed into a Shell stay for its next lines.

```
let big = $(list | where { size > 1000 })
for (const f of big) { copy $f.path RAM: }
print(`${big.length} files copied`)

for (const n of [1, 2, 3]) { run Tick.js $n }; echo all done
function kb(n) { return `${(n / 1024).toFixed(1)}K` }
list | each { `${name}: ${kb(size)}` }
```

- `$( line )` is the values of a command line (an array in code), `$name` and `$name.field` the value of a variable as an argument, `${ expression }` any value; an array alone in a word gives an argument for each item. Inside a word write `n${i}`, not `n$i`.
- There are `let`, `const`, `if`/`else`, `for (... of ...)`, `while`, `break`, `continue`, `function` and `return`, and assignment with `=`, `+=`, `++` and the like. A block's `{ }` sees the variables after the fields of its item.
- A loop that starts a program waits for it, and stops when it fails or Ctrl+C stops it. A script that runs 5 seconds without waiting for anything is stopped, because it would hold the window up. Commands inside `$( )` and inside functions may not start programs.
- `execute` runs a script file the same way. Its plain command lines work as before: a `;` first on a line, or behind a command outside a block, is a comment. Inside a block `;` separates statements.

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

### Processes

Everything that runs is a process with a number: the Workbench itself (always process 1), each Shell (shown with its current directory), and what runs on in a Shell: programs, compilations, answers of the language model, `ping` and `talk`. `ps` (or `status`) lists them, with the Shell each runs in, what it waits for (`input`, `window`, `sound`, `thinking`, `network`, `waiting` for a Shell whose program runs, or `running`) and how long it has run; `ps -l` adds its system calls, lines printed, windows and sound channels. `kill <pid>` (or `break`) stops one as Ctrl+C in its Shell would: its windows close, its sound ends, and a script that waited for it stops. Killing a Shell closes it as `endshell` would, and stops whatever runs in it; the Workbench cannot be stopped.

```
ps
kill 3
```

**Process Monitor** in the Tools menu (Alt+P) shows the same table as it changes; select a line and choose Stop... (or press Delete) to stop it. A program can read the table, its own line marked, but cannot stop anything with it: `await proc.list()` in JavaScript, `processes()` from `"sys"` in AssemblyScript.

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

Programs make sound the same way, as data: `await sound.play('C4 E4 G4', channel)` in JavaScript, `playTune("C4 E4 G4")` from `"sys"` in AssemblyScript. A program can also hand over short samples (up to 64 KB of signed 8-bit values each, eight a program) and play notes with them. `run Projects/Tune.js` shows all of it; Edit in the Icons menu opens its text. A program that keeps time itself hands a note over a little early and says when it is to sound (`sound.start(tune, channel, { at: Date.now() + 100 })`), so that a busy screen does not make it late. A program cannot play a sound file or anything from the network, and its sound ends when it does.

Recordings play too, as long as they are 8-bit PCM: the Amiga's 8SVX files, WAV files (8 bits; stereo is mixed into one channel), and bare signed values from any file when you say so. A double click on a `.8svx`, `.iff` or `.wav` file plays it.

```
play Projects/Chime.8svx
play Voice.wav
play Dump.bin raw 11025
```

A recording may hold up to 1 MB and last up to 60 seconds. The files are read by Browser OS itself, never by the browser's own decoders, so nothing else (MP3, 16-bit WAV, compressed 8SVX) plays.

The browser allows no sound before the first click or key press; until then tunes play in silence. Not built yet: effects and envelopes, stereo, MOD files, a volume gadget. Safari was not tried.

## Language models

Browser OS can run a small language model on your own computer, in WebAssembly (llama.cpp, through [wllama](https://github.com/ngxson/wllama)). None comes with the system: open **AI Models...** in the Tools menu and install one. Each is downloaded once from Hugging Face and kept in this browser.

| Model | Download | Licence |
|---|---|---|
| SmolLM2 135M Instruct | 145 MB | Apache 2.0 |
| SmolLM2 360M Instruct | 271 MB | Apache 2.0 |
| Gemma 3 270M Instruct | 292 MB | Gemma Terms of Use |
| Qwen2.5 0.5B Instruct | 491 MB | Apache 2.0 |

![The AI Models window: each model with its size and licence, one downloading with a progress bar, Qwen2.5 marked "In use"](docs/screenshots/ai-models.png)

The smallest answers fastest and mostly talks nonsense; Qwen2.5 is the best of them at following a request and writing a short command. The one marked "In use" answers:

```
ask how do I copy a file to RAM:?
ai
```

`ask` streams the answer into the Shell (Ctrl+C stops it). It is told what Browser OS is, the current directory, the programs on the disks, the commands, and the parts of the built-in guide that fit the question; `help <topic>` shows you the same guide (`help` lists the topics). The Chat window gets the guide too. `ai` lists the models. **Chat** in the Tools menu (Alt+J) opens a conversation window; Escape or Stop ends an answer.

**AI Shell** in the Tools menu, or `aishell` in any Shell, goes further: say what you want done in plain words, and the model chooses the commands and runs them as if you had typed them.

```
AI 1.Work:> make a drawer Old and move the notes into it
  makedir Old
  rename Notes.txt Old/Notes.txt
Run this? (y/n) y
AI 1.Work:> makedir Old
AI 1.Work:> rename Notes.txt Old/Notes.txt
AI 1.Work:> run the hello program
AI 1.Work:> run Projects/Hello.js
```

A grammar holds its answer to at most four lines of the Shell's own commands, so it cannot wander off into prose or another system's commands, though it can still pick the wrong ones. It asks first before anything is deleted, renamed or written over (`aishell yolo` stops asking), a line that begins with `!` runs as typed, and `aishell off` ends it. `do <request>` does the same for one line in an ordinary Shell. Everything it runs stays inside the sandbox of Browser OS.

Programs may ask too, text in and text out: `await ai.ask('Say hello', { maxTokens: 20 })` in JavaScript, the import `bos.ai_ask` in WebAssembly. Reset to Factory Defaults removes the downloaded models as well.

It runs on the processor, on one thread (GitHub Pages cannot send the headers that several would need). It was tried in Chrome. A browser without WebAssembly's relaxed SIMD may refuse it, because wllama's fallback for those would load code from a CDN, which Browser OS does not do; Safari and Firefox were not tried.

## Tracker

`Projects/Tracker.wasm` is a music tracker with four channels in the spirit of the Amiga's, written by hand in WebAssembly text. Double-click it, or:

```
cd Projects
run Tracker.wasm
```

It opens `Tracker.song` of its drawer (`run Tracker.wasm My.song` opens or begins another). A song is a list of positions that each name a pattern, and a pattern is 64 rows of four cells, one for each channel: `C-3 1 C40` is the note C of octave 3, played with sample 1, with effect C (volume) at 40.

- Shift+Enter plays the song, Enter the pattern, Escape or Space stops.
- Space switches editing on. The arrows move the cursor; on the note of a cell the keys `Z S X D C V G B H N J M` and `Q 2 W 3 E R 5 T 6 Y 7 U` are a piano (by their place on the keyboard, so the same on every layout), on the other parts of a cell you type the hex digits. Delete empties. After each key the cursor goes down a row.
- The buttons change the position, its pattern, the song's length and speed, the sample new notes get, and the piano's octave; SAVE writes the song.
- Effects: `Cxx` volume (00 to 40), `Fxx` speed in ticks to a row, `Dxx` on to the next position, `Bxx` on to position xx. `C00` without a note silences a channel.

The eight samples (square, pulse, triangle, sawtooth, pluck, kick, snare, hi-hat) are calculated by the program when it starts, and the song is a text file of fixed layout that the text editor opens too. `ed Tracker.wat` shows the whole program with its comments, `assemble Tracker.wat` makes it anew after a change, and `hex Tracker.wasm` lists its instructions.

For this, programs got a `tracker` gadget (the face you see, described as data; it reports the keys pressed in it), and WebAssembly programs got windows.

Not built: MOD files (they need more and longer samples than the sound system holds, and repeat points), effects that change a note while it sounds (slides, vibrato, arpeggio), samples from files, copy and paste, undo, and a warning before unsaved changes are lost.
