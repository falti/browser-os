// A Browser OS program in WebAssembly. This is its source, in AssemblyScript: TypeScript
// with number types such as i32 and f64. Hello.wasm beside it is the compiled program.
//
// Change something here, save, and in a Shell in this drawer:
//   compile Hello.ts           writes Hello.wasm
//   run Hello.wasm [name]      or double click its icon
//
// "sys" is the system library:
//   print(text), println(text), eprintln(text), readLine(), args(), exit(code), sleep(ms)
//   open(path, MODE_READ | MODE_WRITE | MODE_APPEND), read(fd, pointer, length),
//   writeBytes(fd, pointer, length), writeString(fd, text), close(fd)
//   readDir(path), stat(path), makeDir(path), remove(path), lastError(), errorText(n)
// A program can import its own files too:  import { helper } from "./helper";
import { args, print, println, readDir, readLine } from "sys";

function main(): void {
  const argv = args();
  let name = argv.length > 1 ? argv[1] : "";
  if (name == "") {
    print("What is your name? ");
    name = readLine();
  }
  println("Hello, " + name + ", from WebAssembly!");

  const entries = readDir("");
  if (entries != null) {
    println("This drawer holds " + entries.length.toString() + " things:");
    for (let i = 0; i < entries.length; i++) {
      println("  " + entries[i].name + (entries[i].isDir ? " (dir)" : ""));
    }
  }
}

main();
