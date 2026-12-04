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

And a hex editor for the bytes of any file: `hex Projects/Greet.wasm`, or Edit Bytes in the Icons menu. A file that is not text opens in it by double click. Typing overwrites, in hexadecimal on the left and as characters on the right; the Insert checkbox makes it insert, and Ctrl+S or Cmd+S saves. When the file is a WebAssembly program, a listing below the bytes shows what they mean, down to each instruction (`local.get 0`, `i32.add`, `call 3  ;; fd_write`): move through the bytes and the listing follows, choose a line and the cursor jumps to its bytes, change a byte and the listing is read again.
