// Count: the lines, words and bytes of files.   run Projects/Count.wasm <file> ...
// Started without a file, as by a double click, it asks for one.
import {
  args, close, eprintln, errorText, exit, lastError, open, print, println, read, readLine, MODE_READ, RETURN_FAIL,
} from "sys";

const BUFFER_SIZE: i32 = 16384;

function main(): void {
  const argv = args();
  if (argv.length < 2) {
    print("Count which file? ");
    const name = readLine().trim();
    if (name == "") return;
    argv.push(name);
  }
  const buffer = heap.alloc(BUFFER_SIZE);
  for (let i = 1; i < argv.length; i++) {
    const fd = open(argv[i], MODE_READ);
    if (fd < 0) {
      eprintln("Count: can't open " + argv[i] + ": " + errorText(lastError()));
      exit(RETURN_FAIL);
    }
    let lines = 0, words = 0, bytes = 0;
    let inWord = false;
    for (;;) {
      const count = read(fd, buffer, BUFFER_SIZE);
      if (count <= 0) break;
      bytes += count;
      for (let j = 0; j < count; j++) {
        const byte = load<u8>(buffer + j);
        if (byte == 10) lines++;
        const blank = byte == 32 || (byte >= 9 && byte <= 13);
        if (!blank && !inWord) words++;
        inWord = !blank;
      }
    }
    close(fd);
    println(
      lines.toString().padStart(7) + words.toString().padStart(8) + bytes.toString().padStart(8) + "  " + argv[i],
    );
  }
}

main();
