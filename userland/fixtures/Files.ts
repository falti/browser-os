// Test fixture: exercises the file calls. Not shipped.
import {
  args, close, eprintln, errorText, exit, lastError, makeDir, open, println, read, remove, sleep,
  stat, writeBytes, writeString, MODE_APPEND, MODE_READ, MODE_WRITE, RETURN_FAIL,
} from "sys";

function fail(what: string): void {
  eprintln(what + ": " + errorText(lastError()));
  exit(RETURN_FAIL);
}

function main(): void {
  const argv = args();
  println("argv0=" + argv[0]);

  if (!makeDir("Out")) fail("makeDir");
  if (makeDir("Out")) fail("second makeDir should fail");
  println("again: " + errorText(lastError()));

  // Every byte value: this cannot be text.
  const all = heap.alloc(256);
  for (let i = 0; i < 256; i++) store<u8>(all + i, <u8>i);
  let fd = open("Out/bytes", MODE_WRITE);
  if (fd < 0) fail("open bytes");
  writeBytes(fd, all, 256);
  if (!close(fd)) fail("close bytes");

  fd = open("Out/text", MODE_WRITE);
  writeString(fd, "first\n");
  close(fd);
  fd = open("Out/text", MODE_APPEND);
  writeString(fd, "zweite Zeile: äöü €\n");
  close(fd);

  fd = open("Out/bytes", MODE_READ);
  const back = heap.alloc(300);
  const count = read(fd, back, 300);
  close(fd);
  let same = count == 256;
  for (let i = 0; i < 256 && same; i++) same = load<u8>(back + i) == <u8>i;
  println("bytes back: " + (same ? "ok" : "wrong"));

  const info = stat("Out/text");
  println("text size: " + (info == null ? "?" : info.size.toString()));
  println("dir: " + (stat("../Box/Out")!.isDir ? "yes" : "no"));

  fd = open("Out/gone", MODE_WRITE);
  close(fd);
  if (!remove("Out/gone")) fail("remove");
  println("gone: " + (stat("Out/gone") == null ? errorText(lastError()) : "still there"));

  sleep(5);
  // Left open on purpose: it must be saved when the program ends.
  fd = open("Out/unclosed", MODE_WRITE);
  writeString(fd, "kept");
  exit(argv.length > 1 ? I32.parseInt(argv[1]) : 0);
}

main();
