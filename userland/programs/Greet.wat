;; Greet.wat - a program written in WebAssembly's own assembler language.
;;
;;   assemble Greet.wat
;;   run Greet.wasm
;;
;; A module can do nothing by itself. This one asks the system for a single function,
;; fd_write, which writes bytes to an open file; file 1 is the Shell window.

(module
  ;; fd_write(file, list of pieces, number of pieces, where to put the count) -> error code
  (import "wasi_snapshot_preview1" "fd_write"
    (func $fd_write (param i32 i32 i32 i32) (result i32)))

  ;; One page of memory (64K). The system reads the text out of it, so it must be exported.
  (memory (export "memory") 1)

  ;; The text, placed in memory at address 16 when the program starts.
  (data (i32.const 16) "Greetings from the assembler!\n")

  ;; The system calls _start, and the program ends when it returns.
  (func (export "_start")
    ;; A piece is two numbers: where the bytes are and how many. It goes at address 0.
    (i32.store (i32.const 0) (i32.const 16))
    (i32.store (i32.const 4) (i32.const 30))

    ;; Write 1 piece, listed at address 0, to file 1; the count written goes to address 8.
    (call $fd_write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8))
    drop))
