;; Tracker.wat - a music tracker with four channels, written in WebAssembly's own
;; assembler language.
;;
;;   run Tracker.wasm            opens Tracker.song of the current drawer
;;   run Tracker.wasm My.song    opens, or begins, another song
;;   assemble Tracker.wat        makes Tracker.wasm anew after a change to this text
;;
;; A song is a list of positions, each naming a pattern; a pattern is 64 rows, and a row
;; holds one cell for each of the four channels:
;;
;;   C-3 1 C40     the note C of octave 3, played with sample 1, effect C with value 40
;;   --- 0 000     nothing
;;
;; Effects (the value is two hex digits):
;;   Cxx  volume of this note, 00 to 40; C00 without a note silences the channel
;;   Fxx  speed: ticks to a row, 01 to 1F; a tick is a fiftieth of a second
;;   Dxx  go on with the next position after this row
;;   Bxx  go on with position xx after this row
;;
;; Keys, while the pattern has the keyboard:
;;   arrows, Page Up/Down, Home, End   move the cursor
;;   Space             edit mode on and off; ends a song that plays
;;   Enter             play the pattern; with Shift, the song.  Escape: stop
;;   Z S X D C V G B H N J M           the piano, one octave; Q 2 W 3 E R 5 T 6 Y 7 U
;;                     the next, I 9 O 0 P a third. In edit mode on the note of a cell
;;                     they write it; they always sound.
;;   0-9 A-F           in edit mode on a digit of a cell: write it
;;   Delete, Backspace in edit mode: empty what the cursor is on
;; After each key that writes, the cursor goes down a row, as in the trackers of old.
;;
;; The eight samples are calculated when the program starts (see $synth):
;;   1 square  2 pulse  3 triangle  4 sawtooth   these sound until the next note
;;   5 pluck   6 kick   7 snare     8 hi-hat     these die away; drums are recorded at A-4
;;
;; The song is kept in memory exactly as it lies in its file, as text:
;;   one line of 40 characters:  SONG LEN 04 SPEED 06     (two hex digits each)
;;   one line of 96 characters:  the pattern of each of the 32 positions, as "00 "
;;   then the patterns, each 64 lines of 40 characters, four cells with "|" between
;; So loading is reading, saving is writing, showing is copying, and editing overwrites
;; characters. The file can be changed in the text editor too, if the lines keep their
;; lengths; what is not understood plays as nothing.

(module
  ;; ---- What the program asks of the system ----------------------------------------

  ;; WASI: the command line, the clock, files.
  (import "wasi_snapshot_preview1" "args_sizes_get" (func $args_sizes_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "args_get" (func $args_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "clock_time_get" (func $clock_time_get (param i32 i64 i32) (result i32)))
  (import "wasi_snapshot_preview1" "path_open"
    (func $path_open (param i32 i32 i32 i32 i32 i64 i64 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_read" (func $fd_read (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_write" (func $fd_write (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_close" (func $fd_close (param i32) (result i32)))

  ;; Browser OS: sound and windows. Each returns 0, or an error number.
  ;; sound_play_at(tune text, its length, channel 0-3, when to begin): the tune begins at
  ;; that time of day, in milliseconds, or at once if that is past. The program goes on.
  (import "bos" "sound_play_at" (func $sound_play_at (param i32 i32 i32 i64) (result i32)))
  ;; sound_stop(channel, or -1 for all)
  (import "bos" "sound_stop" (func $sound_stop (param i32) (result i32)))
  ;; sound_sample(slot 0-7, signed bytes, how many, values a second, 1 to repeat)
  (import "bos" "sound_sample" (func $sound_sample (param i32 i32 i32 i32 i32) (result i32)))
  ;; win_open(description as JSON text, its length, where to put the window's number)
  (import "bos" "win_open" (func $win_open (param i32 i32 i32) (result i32)))
  ;; win_show(window, content as JSON text, its length)
  (import "bos" "win_show" (func $win_show (param i32 i32 i32) (result i32)))
  ;; win_event(window, buffer, its size, where to put the length, milliseconds to wait or -1)
  (import "bos" "win_event" (func $win_event (param i32 i32 i32 i32 i32) (result i32)))

  ;; Three pages of memory (192K), laid out as the names below say.
  (memory (export "memory") 3)

  ;; ---- Where things are in memory ---------------------------------------------------

  (global $IOV i32 (i32.const 0x0000))      ;; a piece for fd_read and fd_write: address, length
  (global $RESULT i32 (i32.const 0x0010))   ;; where a system call puts its answer
  (global $TIME i32 (i32.const 0x0020))     ;; the clock's answer, 8 bytes
  (global $SMP i32 (i32.const 0x0040))      ;; the sample each channel played last, 4 bytes
  (global $SCOPE i32 (i32.const 0x0050))    ;; the level bars, 4 for each channel
  (global $CELL i32 (i32.const 0x0060))     ;; a cell made up to sound a piano key
  (global $EVENT i32 (i32.const 0x0100))    ;; what happened in the window, as text
  (global $NAME i32 (i32.const 0x0200))     ;; the name of the song's file
  (global $TUNE i32 (i32.const 0x0300))     ;; one note as the sound system reads it
  (global $ARGV i32 (i32.const 0x0380))     ;; the addresses of the command line's words
  (global $ARGS i32 (i32.const 0x0400))     ;; and the words themselves
  (global $QUEUE i32 (i32.const 0x1000))    ;; rows that were played and are yet to be shown
  (global $JSON i32 (i32.const 0x2000))     ;; the window's content, written anew each time
  (global $WAVE i32 (i32.const 0x4000))     ;; a sample while it is calculated, 16K
  (global $SONG i32 (i32.const 0x8000))     ;; the song, as in its file:
  (global $LEN i32 (i32.const 0x8009))      ;;   its length in positions, two hex digits
  (global $SPEED i32 (i32.const 0x8012))    ;;   its speed, two hex digits
  (global $ORDER i32 (i32.const 0x8028))    ;;   32 positions, 3 characters each
  (global $PATTERNS i32 (i32.const 0x8088)) ;;   16 patterns of 64 rows of 40 characters

  ;; ---- Fixed texts. Memory starts as zeros, so each ends with a zero byte. ----------

  ;; The window, piece by piece; $content puts the changing parts between them.
  (data (i32.const 0x0800) "{\"title\":\"Tracker\",\"width\":500,\"height\":556,\"content\":")
  (data (i32.const 0x0840) "[{\"type\":\"tracker\",\"id\":\"t\",\"current\":6,\"first\":")
  (data (i32.const 0x0880) ",\"cursor\":{\"row\":6,\"from\":")
  (data (i32.const 0x08a0) ",\"to\":")
  (data (i32.const 0x08b0) "},\"lcd\":[{\"label\":\"POSITION\",\"value\":\"")
  (data (i32.const 0x08e0) "\"},{\"label\":\"PATTERN \",\"value\":\"")
  (data (i32.const 0x0910) "\"},{\"label\":\"LENGTH  \",\"value\":\"")
  (data (i32.const 0x0940) "\"},{\"label\":\"SPEED   \",\"value\":\"")
  (data (i32.const 0x0970) "\"},{\"label\":\"SAMPLE  \",\"value\":\"")
  (data (i32.const 0x09a0) "\"},{\"label\":\"OCTAVE  \",\"value\":\"")
  (data (i32.const 0x09d0) "\"}],\"controls\":[{\"id\":\"P\",\"label\":\"PLAY\",\"pressed\":")
  (data (i32.const 0x0a10) "},{\"id\":\"L\",\"label\":\"PATTERN\",\"pressed\":")
  (data (i32.const 0x0a40) "},{\"id\":\"S\",\"label\":\"STOP\"},{\"id\":\"E\",\"label\":\"EDIT\",\"pressed\":")
  (data (i32.const 0x0a90) "},{\"id\":\"W\",\"label\":\"SAVE\"}],\"menu\":[")
  (data (i32.const 0x0ac0)
    "{\"id\":\"a\",\"label\":\"POS -\"},{\"id\":\"b\",\"label\":\"POS +\"},"
    "{\"id\":\"c\",\"label\":\"PAT -\"},{\"id\":\"d\",\"label\":\"PAT +\"},"
    "{\"id\":\"e\",\"label\":\"LEN -\"},{\"id\":\"f\",\"label\":\"LEN +\"},"
    "{\"id\":\"g\",\"label\":\"SPD -\"},{\"id\":\"h\",\"label\":\"SPD +\"},"
    "{\"id\":\"i\",\"label\":\"SMP -\"},{\"id\":\"j\",\"label\":\"SMP +\"},"
    "{\"id\":\"k\",\"label\":\"OCT -\"},{\"id\":\"l\",\"label\":\"OCT +\"}")
  (data (i32.const 0x0c80) "],\"status\":[\"")
  (data (i32.const 0x0ca0) "\",\"")
  (data (i32.const 0x0cb0) "\"],\"rows\":[")
  (data (i32.const 0x0cc0) "],\"scope\":[")
  (data (i32.const 0x0cd0) "]}]")
  (data (i32.const 0x0ce0) "true")
  (data (i32.const 0x0ce8) "false")

  ;; The first field of the status line, by mode: stopped, song, pattern; and edit.
  (data (i32.const 0x0d00) "STOPPED")
  (data (i32.const 0x0d10) "SONG")
  (data (i32.const 0x0d20) "PATTERN")
  (data (i32.const 0x0d30) "EDIT")
  ;; Its last field: what was done last.
  (data (i32.const 0x0d40) "Space: edit  Enter: play")
  (data (i32.const 0x0d60) "Loaded")
  (data (i32.const 0x0d80) "A new song")
  (data (i32.const 0x0da0) "Saved")
  (data (i32.const 0x0dc0) "Could not be saved")

  ;; An empty row, and the first line of a new song.
  (data (i32.const 0x0e00) "--- 0 000|--- 0 000|--- 0 000|--- 0 000\n")
  (data (i32.const 0x0e30) "SONG LEN 01 SPEED 06                   \n")
  ;; The twelve notes of an octave, two characters each.
  (data (i32.const 0x0e60) "C-C#D-D#E-F-F#G-G#A-A#B-")
  ;; The piano: for the keys A to Z, and below for 0 to 9, which note it is, counted in
  ;; half tones from 1 (the Z key); 0 is no note. Keys are told by their place on the
  ;; keyboard, so the piano is the same on every layout.
  (data (i32.const 0x0e80)
    "\00\08\05\04\11\00\07\09\19\0b\00\00\0c\0a\1b\1d\0d\12\02\14\18\06\0f\03\16\01")
  (data (i32.const 0x0ea0) "\1c\00\0e\10\00\13\15\17\00\1a")
  (data (i32.const 0x0eb0) "Tracker.song")
  ;; The names of keys, as the window tells them.
  (data (i32.const 0x0ec0) "ArrowUp")
  (data (i32.const 0x0ed0) "ArrowDown")
  (data (i32.const 0x0ee0) "ArrowLeft")
  (data (i32.const 0x0ef0) "ArrowRight")
  (data (i32.const 0x0f00) "PageUp")
  (data (i32.const 0x0f10) "PageDown")
  (data (i32.const 0x0f20) "Home")
  (data (i32.const 0x0f28) "End")
  (data (i32.const 0x0f30) "Space")
  (data (i32.const 0x0f38) "Enter")
  (data (i32.const 0x0f40) "NumpadEnter")
  (data (i32.const 0x0f50) "Escape")
  (data (i32.const 0x0f58) "Delete")
  (data (i32.const 0x0f60) "Backspace")
  ;; The words of a note for the sound system: "sample3 vol:50 C#4:4000".
  (data (i32.const 0x0f70) "sample")
  (data (i32.const 0x0f78) " vol:")
  (data (i32.const 0x0f80) "-:1")

  ;; ---- What the program remembers ----------------------------------------------------

  (global $out (mut i32) (i32.const 0))      ;; where the next character of a text goes
  (global $win (mut i32) (i32.const 0))      ;; the window's number
  (global $namelen (mut i32) (i32.const 0))
  (global $pos (mut i32) (i32.const 0))      ;; the cursor: position of the song,
  (global $row (mut i32) (i32.const 0))      ;;   row of its pattern, 0 to 63,
  (global $chan (mut i32) (i32.const 0))     ;;   channel, 0 to 3,
  (global $field (mut i32) (i32.const 0))    ;;   and part of the cell: 0 note, 1 sample, 2 to 4 effect
  (global $edit (mut i32) (i32.const 0))     ;; 1 while keys write
  (global $mode (mut i32) (i32.const 0))     ;; 0 stopped, 1 the song plays, 2 the pattern
  (global $fresh (mut i32) (i32.const 0))    ;; 1 until the first row has played
  (global $speed (mut i32) (i32.const 6))    ;; ticks to a row, while playing
  (global $break (mut i32) (i32.const 0))    ;; effect D was met in this row
  (global $jump (mut i32) (i32.const 0))     ;; effect B was met: its position plus 1
  (global $due (mut i64) (i64.const 0))      ;; when the next row is to sound, in milliseconds
  (global $qhead (mut i32) (i32.const 0))    ;; the queue: the number of the oldest row in it
  (global $qtail (mut i32) (i32.const 0))    ;;   and of the next to come; equal when empty
  (global $vpos (mut i32) (i32.const 0))     ;; while playing: the position and the row that
  (global $vrow (mut i32) (i32.const 0))     ;;   sound now, which is what the window shows
  (global $octave (mut i32) (i32.const 2))   ;; the octave of the Z key
  (global $sample (mut i32) (i32.const 1))   ;; the sample new notes are written with, 1 to 8
  (global $msg (mut i32) (i32.const 0x0d40)) ;; the text at the end of the status line
  (global $phase (mut i32) (i32.const 0))    ;; for $synth: where the kick's wave is
  (global $seed (mut i32) (i32.const 1))     ;; for $synth: the last random number

  ;; ---- Writing text -------------------------------------------------------------------

  ;; Appends one character at $out.
  (func $emitc (param $c i32)
    (i32.store8 (global.get $out) (local.get $c))
    (global.set $out (i32.add (global.get $out) (i32.const 1))))

  ;; Appends a text that ends with a zero byte.
  (func $emit (param $s i32)
    (local $c i32)
    (block $done
      (loop $next
        (local.set $c (i32.load8_u (local.get $s)))
        (br_if $done (i32.eqz (local.get $c)))
        (call $emitc (local.get $c))
        (local.set $s (i32.add (local.get $s) (i32.const 1)))
        (br $next))))

  ;; Appends a number in decimal.
  (func $emitn (param $n i32)
    (if (i32.lt_s (local.get $n) (i32.const 0))
      (then
        (call $emitc (i32.const 45)) ;; "-"
        (local.set $n (i32.sub (i32.const 0) (local.get $n)))))
    (if (i32.ge_u (local.get $n) (i32.const 10))
      (then (call $emitn (i32.div_u (local.get $n) (i32.const 10)))))
    (call $emitc (i32.add (i32.const 48) (i32.rem_u (local.get $n) (i32.const 10)))))

  ;; Appends $len characters from $a. What would end a JSON text early becomes "?".
  (func $emitsafe (param $a i32) (param $len i32)
    (local $c i32)
    (block $done
      (loop $next
        (br_if $done (i32.eqz (local.get $len)))
        (local.set $c (i32.load8_u (local.get $a)))
        (if (i32.or
              (i32.or (i32.lt_u (local.get $c) (i32.const 32)) (i32.gt_u (local.get $c) (i32.const 126)))
              (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 92))))
          (then (local.set $c (i32.const 63))))
        (call $emitc (local.get $c))
        (local.set $a (i32.add (local.get $a) (i32.const 1)))
        (local.set $len (i32.sub (local.get $len) (i32.const 1)))
        (br $next))))

  ;; Copies $len bytes.
  (func $copy (param $to i32) (param $from i32) (param $len i32)
    (block $done
      (loop $next
        (br_if $done (i32.eqz (local.get $len)))
        (i32.store8 (local.get $to) (i32.load8_u (local.get $from)))
        (local.set $to (i32.add (local.get $to) (i32.const 1)))
        (local.set $from (i32.add (local.get $from) (i32.const 1)))
        (local.set $len (i32.sub (local.get $len) (i32.const 1)))
        (br $next))))

  ;; ---- Hex digits -----------------------------------------------------------------------

  ;; What a hex digit is worth, or -1 for another character.
  (func $hexval (param $c i32) (result i32)
    (if (i32.lt_u (i32.sub (local.get $c) (i32.const 48)) (i32.const 10))
      (then (return (i32.sub (local.get $c) (i32.const 48)))))
    (local.set $c (i32.or (local.get $c) (i32.const 32))) ;; a capital becomes a small letter
    (if (i32.lt_u (i32.sub (local.get $c) (i32.const 97)) (i32.const 6))
      (then (return (i32.sub (local.get $c) (i32.const 87)))))
    (i32.const -1))

  ;; The digit for 0 to 15.
  (func $hexchar (param $v i32) (result i32)
    (select
      (i32.add (local.get $v) (i32.const 48))
      (i32.add (local.get $v) (i32.const 55))
      (i32.lt_u (local.get $v) (i32.const 10))))

  ;; Reads the two hex digits at $a; anything else counts as 0.
  (func $hex2 (param $a i32) (result i32)
    (local $h i32) (local $l i32)
    (local.set $h (call $hexval (i32.load8_u (local.get $a))))
    (local.set $l (call $hexval (i32.load8_u (i32.add (local.get $a) (i32.const 1)))))
    (if (i32.lt_s (i32.or (local.get $h) (local.get $l)) (i32.const 0))
      (then (return (i32.const 0))))
    (i32.add (i32.shl (local.get $h) (i32.const 4)) (local.get $l)))

  ;; Writes $v as two hex digits at $a.
  (func $puthex2 (param $a i32) (param $v i32)
    (i32.store8 (local.get $a) (call $hexchar (i32.shr_u (local.get $v) (i32.const 4))))
    (i32.store8 (i32.add (local.get $a) (i32.const 1)) (call $hexchar (i32.and (local.get $v) (i32.const 15)))))

  ;; $v, but not below $lo and not above $hi.
  (func $clamp (param $v i32) (param $lo i32) (param $hi i32) (result i32)
    (if (i32.lt_s (local.get $v) (local.get $lo)) (then (return (local.get $lo))))
    (if (i32.gt_s (local.get $v) (local.get $hi)) (then (return (local.get $hi))))
    (local.get $v))

  ;; Changes the two hex digits at $a by $by, within $lo and $hi.
  (func $nudge (param $a i32) (param $by i32) (param $lo i32) (param $hi i32)
    (call $puthex2 (local.get $a)
      (call $clamp (i32.add (call $hex2 (local.get $a)) (local.get $by)) (local.get $lo) (local.get $hi))))

  ;; ---- The song -------------------------------------------------------------------------

  ;; Where position $p keeps its pattern's number.
  (func $orderat (param $p i32) (result i32)
    (i32.add (global.get $ORDER) (i32.mul (local.get $p) (i32.const 3))))

  ;; Where row $r of the pattern of position $p lies.
  (func $rowat (param $p i32) (param $r i32) (result i32)
    (i32.add
      (i32.add (global.get $PATTERNS)
        (i32.mul (call $clamp (call $hex2 (call $orderat (local.get $p))) (i32.const 0) (i32.const 15))
                 (i32.const 2560)))
      (i32.mul (local.get $r) (i32.const 40))))

  ;; The position and the row the user sees. While the song plays, $pos and $row run
  ;; ahead of that: they are the row whose notes were handed over last.
  (func $seenpos (result i32)
    (select (global.get $vpos) (global.get $pos) (global.get $mode)))
  (func $seenrow (result i32)
    (select (global.get $vrow) (global.get $row) (global.get $mode)))

  ;; Where the cell under the cursor lies.
  (func $cellat (result i32)
    (i32.add (call $rowat (call $seenpos) (call $seenrow)) (i32.mul (global.get $chan) (i32.const 10))))

  ;; Puts row $r of all patterns (0 to 1023) into its form: a "|" between the cells, a
  ;; line end behind them, and no character that could not be shown.
  (func $tidy (param $r i32)
    (local $a i32) (local $i i32) (local $c i32)
    (local.set $a (i32.add (global.get $PATTERNS) (i32.mul (local.get $r) (i32.const 40))))
    (loop $next
      (local.set $c (i32.load8_u (i32.add (local.get $a) (local.get $i))))
      (if (i32.eq (local.get $i) (i32.const 39))
        (then (local.set $c (i32.const 10)))
        (else
          (if (i32.eq (i32.rem_u (local.get $i) (i32.const 10)) (i32.const 9))
            (then (local.set $c (i32.const 124))) ;; "|"
            (else
              (if (i32.or
                    (i32.or (i32.lt_u (local.get $c) (i32.const 32)) (i32.gt_u (local.get $c) (i32.const 126)))
                    (i32.or (i32.eq (local.get $c) (i32.const 34)) (i32.eq (local.get $c) (i32.const 92))))
                (then (local.set $c (i32.const 45)))))))) ;; "-"
      (i32.store8 (i32.add (local.get $a) (local.get $i)) (local.get $c))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $i) (i32.const 40)))))

  ;; An empty song: one position, speed 6, nothing in the patterns.
  (func $new
    (local $i i32)
    (call $copy (global.get $SONG) (i32.const 0x0e30) (i32.const 40))
    (loop $order
      (call $puthex2 (call $orderat (local.get $i)) (i32.const 0))
      (i32.store8 (i32.add (call $orderat (local.get $i)) (i32.const 2)) (i32.const 32))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $order (i32.lt_u (local.get $i) (i32.const 32))))
    ;; The line of positions ends where its last blank would be.
    (i32.store8 (i32.add (global.get $ORDER) (i32.const 95)) (i32.const 10))
    (local.set $i (i32.const 0))
    (loop $rows
      (call $copy (i32.add (global.get $PATTERNS) (i32.mul (local.get $i) (i32.const 40))) (i32.const 0x0e00) (i32.const 40))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $rows (i32.lt_u (local.get $i) (i32.const 1024)))))

  ;; Finds the song's name: the first word of the command line, or "Tracker.song".
  (func $name
    (local $a i32)
    (local.set $a (i32.const 0x0eb0))
    ;; How many words there are goes to $RESULT, how long they are together behind it.
    (drop (call $args_sizes_get (global.get $RESULT) (i32.add (global.get $RESULT) (i32.const 4))))
    ;; Only a command line that fits the room kept for it is looked at: 2 to 32 words.
    (if (i32.and
          (i32.lt_u (i32.sub (i32.load (global.get $RESULT)) (i32.const 2)) (i32.const 31))
          (i32.le_u (i32.load (i32.add (global.get $RESULT) (i32.const 4))) (i32.const 1024)))
      (then
        (drop (call $args_get (global.get $ARGV) (global.get $ARGS)))
        ;; Word 0 is the program's own name, word 1 the first behind it.
        (local.set $a (i32.load (i32.add (global.get $ARGV) (i32.const 4))))))
    (block $done
      (loop $next
        (br_if $done (i32.eqz (i32.load8_u (i32.add (local.get $a) (global.get $namelen)))))
        (br_if $done (i32.ge_u (global.get $namelen) (i32.const 100)))
        (i32.store8 (i32.add (global.get $NAME) (global.get $namelen))
          (i32.load8_u (i32.add (local.get $a) (global.get $namelen))))
        (global.set $namelen (i32.add (global.get $namelen) (i32.const 1)))
        (br $next))))

  ;; Opens the song's file in the current drawer (file 3). $oflags 0 reads; 9 makes the
  ;; file or empties it, for writing. Returns the file's number, or -1.
  (func $open (param $oflags i32) (result i32)
    (if (call $path_open (i32.const 3) (i32.const 0) (global.get $NAME) (global.get $namelen)
          (local.get $oflags)
          (select (i64.const 64) (i64.const 0) (local.get $oflags)) ;; the right to write
          (i64.const 0) (i32.const 0) (global.get $RESULT))
      (then (return (i32.const -1))))
    (i32.load (global.get $RESULT)))

  ;; Reads the song from its file. What the file lacks stays empty, and what it holds is
  ;; put into form, so that every file can be opened.
  (func $load
    (local $fd i32) (local $n i32) (local $i i32)
    (call $new)
    (global.set $msg (i32.const 0x0d80)) ;; "A new song"
    (local.set $fd (call $open (i32.const 0)))
    (if (i32.lt_s (local.get $fd) (i32.const 0)) (then (return)))
    (i32.store (global.get $IOV) (global.get $SONG))
    (i32.store (i32.add (global.get $IOV) (i32.const 4)) (i32.const 41096)) ;; 136 + 16 * 2560
    (drop (call $fd_read (local.get $fd) (global.get $IOV) (i32.const 1) (global.get $RESULT)))
    (local.set $n (i32.load (global.get $RESULT)))
    (drop (call $fd_close (local.get $fd)))
    ;; Too short to hold even the two first lines: not a song.
    (if (i32.lt_u (local.get $n) (i32.const 136))
      (then (call $new) (return)))
    ;; The first line anew, with its two numbers kept if they make sense.
    (local.set $i (call $clamp (call $hex2 (global.get $LEN)) (i32.const 1) (i32.const 32)))
    (local.set $fd (call $clamp (call $hex2 (global.get $SPEED)) (i32.const 1) (i32.const 31)))
    (call $copy (global.get $SONG) (i32.const 0x0e30) (i32.const 40))
    (call $puthex2 (global.get $LEN) (local.get $i))
    (call $puthex2 (global.get $SPEED) (local.get $fd))
    ;; The positions: each a pattern from 00 to 0F.
    (local.set $i (i32.const 0))
    (loop $order
      (call $nudge (call $orderat (local.get $i)) (i32.const 0) (i32.const 0) (i32.const 15))
      (i32.store8 (i32.add (call $orderat (local.get $i)) (i32.const 2)) (i32.const 32))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $order (i32.lt_u (local.get $i) (i32.const 32))))
    (i32.store8 (i32.add (global.get $ORDER) (i32.const 95)) (i32.const 10))
    ;; The rows: those the file held whole are tidied, the others emptied again.
    (local.set $i (i32.const 0))
    (loop $rows
      (if (i32.le_u (i32.add (i32.const 176) (i32.mul (local.get $i) (i32.const 40))) (local.get $n))
        (then (call $tidy (local.get $i)))
        (else
          (call $copy (i32.add (global.get $PATTERNS) (i32.mul (local.get $i) (i32.const 40))) (i32.const 0x0e00) (i32.const 40))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $rows (i32.lt_u (local.get $i) (i32.const 1024))))
    (global.set $msg (i32.const 0x0d60))) ;; "Loaded"

  ;; 1 if row $r of all patterns (0 to 1023) holds nothing.
  (func $isempty (param $r i32) (result i32)
    (local $a i32) (local $i i32)
    (local.set $a (i32.add (global.get $PATTERNS) (i32.mul (local.get $r) (i32.const 40))))
    (loop $next
      (if (i32.ne (i32.load8_u (i32.add (local.get $a) (local.get $i)))
                  (i32.load8_u (i32.add (i32.const 0x0e00) (local.get $i))))
        (then (return (i32.const 0))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $i) (i32.const 40))))
    (i32.const 1))

  ;; Writes the song to its file: the two first lines and the patterns up to the last
  ;; that holds something or is named by a position.
  (func $save
    (local $fd i32) (local $rows i32) (local $i i32) (local $p i32)
    (global.set $msg (i32.const 0x0dc0)) ;; "Could not be saved", until it is
    ;; The last row that holds something decides how many patterns are needed...
    (local.set $rows (i32.const 1024))
    (block $found
      (loop $back
        (br_if $found (i32.eqz (local.get $rows)))
        (br_if $found (i32.eqz (call $isempty (i32.sub (local.get $rows) (i32.const 1)))))
        (local.set $rows (i32.sub (local.get $rows) (i32.const 1)))
        (br $back)))
    (local.set $p (i32.div_u (i32.add (local.get $rows) (i32.const 63)) (i32.const 64)))
    ;; ...unless a position of the song names a later one. At least one is written.
    (loop $order
      (local.set $p (call $clamp (local.get $p)
        (i32.add (call $hex2 (call $orderat (local.get $i))) (i32.const 1)) (i32.const 16)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $order (i32.lt_u (local.get $i) (call $hex2 (global.get $LEN)))))
    (local.set $fd (call $open (i32.const 9)))
    (if (i32.lt_s (local.get $fd) (i32.const 0)) (then (return)))
    (i32.store (global.get $IOV) (global.get $SONG))
    (i32.store (i32.add (global.get $IOV) (i32.const 4))
      (i32.add (i32.const 136) (i32.mul (local.get $p) (i32.const 2560))))
    (local.set $i (call $fd_write (local.get $fd) (global.get $IOV) (i32.const 1) (global.get $RESULT)))
    ;; The file reaches the disk when it is closed, so that is where a full disk shows.
    (if (i32.or (call $fd_close (local.get $fd)) (local.get $i)) (then (return)))
    (global.set $msg (i32.const 0x0da0))) ;; "Saved"

  ;; ---- The samples ------------------------------------------------------------------------

  ;; Value $i of $n of a sound, -128 to 127. $kind: 0 square, 1 pulse, 2 triangle,
  ;; 3 sawtooth (one wave is 64 values), 4 pluck, 5 kick, 6 noise that dies away.
  (func $value (param $kind i32) (param $i i32) (param $n i32) (result i32)
    (local $w i32) (local $e i32) (local $e2 i32) (local $t i32)
    (local.set $w (i32.and (local.get $i) (i32.const 63)))  ;; where in the wave
    ;; How much is left of the sound: 256 at its start, 0 at its end; and that squared,
    ;; which falls faster.
    (local.set $e (i32.div_u (i32.shl (i32.sub (local.get $n) (local.get $i)) (i32.const 8)) (local.get $n)))
    (local.set $e2 (i32.shr_u (i32.mul (local.get $e) (local.get $e)) (i32.const 8)))
    (if (i32.eqz (local.get $kind))
      (then (return (select (i32.const 90) (i32.const -90) (i32.lt_u (local.get $w) (i32.const 32))))))
    (if (i32.eq (local.get $kind) (i32.const 1))
      (then (return (select (i32.const 90) (i32.const -90) (i32.lt_u (local.get $w) (i32.const 8))))))
    (if (i32.eq (local.get $kind) (i32.const 2))
      (then
        ;; Down from 112 to -112 and up again: the distance from the middle, stretched.
        (local.set $t (i32.sub (local.get $w) (i32.const 32)))
        (if (i32.lt_s (local.get $t) (i32.const 0)) (then (local.set $t (i32.sub (i32.const 0) (local.get $t)))))
        (return (i32.sub (i32.mul (local.get $t) (i32.const 7)) (i32.const 112)))))
    (if (i32.eq (local.get $kind) (i32.const 3))
      (then (return (i32.sub (i32.mul (local.get $w) (i32.const 3)) (i32.const 96)))))
    (if (i32.eq (local.get $kind) (i32.const 4))
      (then
        (return (i32.shr_s
          (i32.mul (select (i32.const 100) (i32.const -100) (i32.lt_u (local.get $w) (i32.const 32))) (local.get $e))
          (i32.const 8)))))
    (if (i32.eq (local.get $kind) (i32.const 5))
      (then
        ;; A triangle wave that starts high and falls fast. $phase runs through one wave
        ;; from 0 to 65535, by a step that shrinks with the sound.
        (global.set $phase (i32.and
          (i32.add (global.get $phase) (i32.add (i32.const 100) (i32.shl (local.get $e2) (i32.const 2))))
          (i32.const 0xffff)))
        (local.set $t (i32.sub (i32.shr_u (global.get $phase) (i32.const 8)) (i32.const 128)))
        (if (i32.lt_s (local.get $t) (i32.const 0)) (then (local.set $t (i32.sub (i32.const 0) (local.get $t)))))
        (return (i32.shr_s
          (i32.mul (i32.sub (i32.shl (local.get $t) (i32.const 1)) (i32.const 128)) (i32.sub (local.get $e) (i32.const 1)))
          (i32.const 8)))))
    ;; Noise: each value a new random number, of which the middle bits are the best.
    (global.set $seed (i32.add (i32.mul (global.get $seed) (i32.const 1103515245)) (i32.const 12345)))
    (i32.shr_s
      (i32.mul
        (i32.sub (i32.and (i32.shr_u (global.get $seed) (i32.const 16)) (i32.const 255)) (i32.const 128))
        (local.get $e2))
      (i32.const 8)))

  ;; Calculates a sample of $n values and hands it to the sound system as number $slot.
  ;; 28160 values a second make a wave of 64 values the note A-4 (440 Hz), which is the
  ;; note at which the sound system plays a sample as it was recorded.
  (func $make (param $slot i32) (param $kind i32) (param $n i32) (param $loop i32)
    (local $i i32)
    (loop $next
      (i32.store8 (i32.add (global.get $WAVE) (local.get $i))
        (call $value (local.get $kind) (local.get $i) (local.get $n)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $i) (local.get $n))))
    (drop (call $sound_sample (local.get $slot) (global.get $WAVE) (local.get $n) (i32.const 28160) (local.get $loop))))

  (func $synth
    (call $make (i32.const 0) (i32.const 0) (i32.const 64) (i32.const 1))    ;; 1 square
    (call $make (i32.const 1) (i32.const 1) (i32.const 64) (i32.const 1))    ;; 2 pulse
    (call $make (i32.const 2) (i32.const 2) (i32.const 64) (i32.const 1))    ;; 3 triangle
    (call $make (i32.const 3) (i32.const 3) (i32.const 64) (i32.const 1))    ;; 4 sawtooth
    (call $make (i32.const 4) (i32.const 4) (i32.const 16384) (i32.const 0)) ;; 5 pluck
    (call $make (i32.const 5) (i32.const 5) (i32.const 8192) (i32.const 0))  ;; 6 kick
    (call $make (i32.const 6) (i32.const 6) (i32.const 8192) (i32.const 0))  ;; 7 snare
    (call $make (i32.const 7) (i32.const 6) (i32.const 2048) (i32.const 0))) ;; 8 hi-hat

  ;; ---- Playing ----------------------------------------------------------------------------

  ;; The time in milliseconds, from a clock that only runs forward.
  (func $now (result i64)
    (drop (call $clock_time_get (i32.const 1) (i64.const 0) (global.get $TIME)))
    (i64.div_u (i64.load (global.get $TIME)) (i64.const 1000000)))

  ;; The time of day in milliseconds, which is how the sound system is told a moment.
  (func $today (result i64)
    (drop (call $clock_time_get (i32.const 0) (i64.const 0) (global.get $TIME)))
    (i64.div_u (i64.load (global.get $TIME)) (i64.const 1000000)))

  ;; Starts the note of the cell at $cell on channel $ch, at volume $vol (0 to 100) and
  ;; for at most $ms milliseconds, at the time of day $at (0: at once). Returns 1 if the
  ;; cell held a note.
  (func $note (param $ch i32) (param $cell i32) (param $vol i32) (param $ms i32) (param $at i64) (result i32)
    (local $letter i32) (local $octave i32) (local $digit i32)
    (local.set $letter (i32.load8_u (local.get $cell)))
    (local.set $octave (i32.load8_u (i32.add (local.get $cell) (i32.const 2))))
    ;; A note is a letter from A to G and an octave from 1 to 7.
    (if (i32.or
          (i32.ge_u (i32.sub (local.get $letter) (i32.const 65)) (i32.const 7))
          (i32.ge_u (i32.sub (local.get $octave) (i32.const 49)) (i32.const 7)))
      (then (return (i32.const 0))))
    ;; A sample from 1 to 8 is the channel's from now on; without one the last is kept.
    (local.set $digit (i32.sub (i32.load8_u (i32.add (local.get $cell) (i32.const 4))) (i32.const 49)))
    (if (i32.lt_u (local.get $digit) (i32.const 8))
      (then (i32.store8 (i32.add (global.get $SMP) (local.get $ch)) (local.get $digit))))
    ;; The note as text: "sample3 vol:50 C#4:4000". The sound system knows the names.
    (global.set $out (global.get $TUNE))
    (call $emit (i32.const 0x0f70))
    (call $emitc (i32.add (i32.const 48) (i32.load8_u (i32.add (global.get $SMP) (local.get $ch)))))
    (call $emit (i32.const 0x0f78))
    (call $emitn (local.get $vol))
    (call $emitc (i32.const 32))
    (call $emitc (local.get $letter))
    (if (i32.eq (i32.load8_u (i32.add (local.get $cell) (i32.const 1))) (i32.const 35)) ;; "#"
      (then (call $emitc (i32.const 35))))
    (call $emitc (local.get $octave))
    (call $emitc (i32.const 58)) ;; ":"
    (call $emitn (local.get $ms))
    ;; A new tune takes the place of the one on its channel, as a note does in a tracker.
    (drop (call $sound_play_at (global.get $TUNE) (i32.sub (global.get $out) (global.get $TUNE)) (local.get $ch) (local.get $at)))
    (i32.const 1))

  ;; Plays the cursor's row, to sound at the time of day $at: the note and the effect of
  ;; each channel.
  (func $playrow (param $at i64)
    (local $ch i32) (local $cell i32) (local $cmd i32) (local $v i32) (local $vol i32)
    (local $played i32) (local $bars i32)
    (loop $next
      (local.set $cell (i32.add (call $rowat (global.get $pos) (global.get $row)) (i32.mul (local.get $ch) (i32.const 10))))
      (local.set $cmd (i32.load8_u (i32.add (local.get $cell) (i32.const 6))))
      (local.set $v (call $hex2 (i32.add (local.get $cell) (i32.const 7))))
      (local.set $vol (i32.const 100))
      (if (i32.eq (local.get $cmd) (i32.const 67)) ;; C: volume, 40 hex is all of it
        (then (local.set $vol (i32.div_u
          (i32.mul (call $clamp (local.get $v) (i32.const 0) (i32.const 64)) (i32.const 100)) (i32.const 64)))))
      (if (i32.and (i32.eq (local.get $cmd) (i32.const 70)) ;; F: speed
            (i32.lt_u (i32.sub (local.get $v) (i32.const 1)) (i32.const 31)))
        (then (global.set $speed (local.get $v))))
      (if (i32.eq (local.get $cmd) (i32.const 68)) ;; D: on to the next position
        (then (global.set $break (i32.const 1))))
      (if (i32.eq (local.get $cmd) (i32.const 66)) ;; B: on to a position
        (then (global.set $jump (i32.add (local.get $v) (i32.const 1)))))
      (local.set $played (call $note (local.get $ch) (local.get $cell) (local.get $vol) (i32.const 4000) (local.get $at)))
      ;; A note that sounds cannot be changed any more, only ended: C00 alone does that,
      ;; with a tune that is one short rest ("-:1") and takes the note's place on time.
      (if (i32.and (i32.eqz (local.get $played))
            (i32.and (i32.eq (local.get $cmd) (i32.const 67)) (i32.eqz (local.get $v))))
        (then (drop (call $sound_play_at (i32.const 0x0f80) (i32.const 3) (local.get $ch) (local.get $at)))))
      ;; The channel's four level bars move on by one; the first shows this row.
      (local.set $bars (i32.add (global.get $SCOPE) (i32.shl (local.get $ch) (i32.const 2))))
      (i32.store8 (i32.add (local.get $bars) (i32.const 3)) (i32.load8_u (i32.add (local.get $bars) (i32.const 2))))
      (i32.store8 (i32.add (local.get $bars) (i32.const 2)) (i32.load8_u (i32.add (local.get $bars) (i32.const 1))))
      (i32.store8 (i32.add (local.get $bars) (i32.const 1)) (i32.load8_u (local.get $bars)))
      (i32.store8 (local.get $bars)
        (select (local.get $vol) (i32.shr_u (i32.load8_u (local.get $bars)) (i32.const 1)) (local.get $played)))
      (local.set $ch (i32.add (local.get $ch) (i32.const 1)))
      (br_if $next (i32.lt_u (local.get $ch) (i32.const 4)))))

  ;; Moves on to the row that plays next.
  (func $advance
    (if (global.get $jump)
      (then
        ;; Effect B. While only the pattern plays, it starts the pattern again.
        (if (i32.eq (global.get $mode) (i32.const 1))
          (then (global.set $pos (i32.sub (global.get $jump) (i32.const 1)))))
        (global.set $row (i32.const 63))))
    (if (global.get $break) (then (global.set $row (i32.const 63))))
    (global.set $row (i32.add (global.get $row) (i32.const 1)))
    (if (i32.gt_u (global.get $row) (i32.const 63))
      (then
        (global.set $row (i32.const 0))
        (if (i32.and (i32.eq (global.get $mode) (i32.const 1)) (i32.eqz (global.get $jump)))
          (then (global.set $pos (i32.add (global.get $pos) (i32.const 1)))))
        ;; Behind the song's last position it begins again.
        (if (i32.ge_u (global.get $pos) (call $hex2 (global.get $LEN)))
          (then
            (if (i32.eq (global.get $mode) (i32.const 1)) (then (global.set $pos (i32.const 0))))))))
    (global.set $jump (i32.const 0))
    (global.set $break (i32.const 0)))

  ;; Begins to play: the song from the cursor's position ($m is 1), or its pattern, again
  ;; and again (2).
  (func $start (param $m i32)
    (global.set $mode (local.get $m))
    (global.set $fresh (i32.const 1))
    (global.set $jump (i32.const 0))
    (global.set $break (i32.const 0))
    (global.set $row (i32.const 0))
    (global.set $speed (call $clamp (call $hex2 (global.get $SPEED)) (i32.const 1) (i32.const 31)))
    (global.set $qhead (global.get $qtail))
    (global.set $vpos (global.get $pos))
    (global.set $vrow (i32.const 0))
    ;; The first row sounds a tenth of a second from now, so that it too is set on the
    ;; sound system's clock and the second follows it exactly.
    (global.set $due (i64.add (call $now) (i64.const 100))))

  ;; Ends the playing, and with it the notes that were handed over for later. The cursor
  ;; stays on the row that sounded last.
  (func $stop
    (if (global.get $mode)
      (then
        (global.set $pos (global.get $vpos))
        (global.set $row (global.get $vrow))))
    (global.set $mode (i32.const 0))
    (drop (call $sound_stop (i32.const -1))))

  ;; The queue holds the rows whose notes are handed over but which do not sound yet: for
  ;; each, 16 bytes with the time it is due (8), its position (4) and its row (4). Sixteen
  ;; fit, in a ring: number 16 lies where number 0 lay.
  (func $queued (param $n i32) (result i32)
    (i32.add (global.get $QUEUE) (i32.shl (i32.and (local.get $n) (i32.const 15)) (i32.const 4))))

  ;; Puts the row just played into the queue.
  (func $enqueue
    (local $a i32)
    (local.set $a (call $queued (global.get $qtail)))
    (i64.store (local.get $a) (global.get $due))
    (i32.store (i32.add (local.get $a) (i32.const 8)) (global.get $pos))
    (i32.store (i32.add (local.get $a) (i32.const 12)) (global.get $row))
    (global.set $qtail (i32.add (global.get $qtail) (i32.const 1))))

  ;; Takes from the queue every row that is due at $now; the last of them is the one to
  ;; see. Returns 1 if there was one.
  (func $arrived (param $now i64) (result i32)
    (local $a i32) (local $any i32)
    (block $done
      (loop $next
        (br_if $done (i32.eq (global.get $qhead) (global.get $qtail)))
        (local.set $a (call $queued (global.get $qhead)))
        (br_if $done (i64.gt_u (i64.load (local.get $a)) (local.get $now)))
        (global.set $vpos (i32.load (i32.add (local.get $a) (i32.const 8))))
        (global.set $vrow (i32.load (i32.add (local.get $a) (i32.const 12))))
        (global.set $qhead (i32.add (global.get $qhead) (i32.const 1)))
        (local.set $any (i32.const 1))
        (br $next)))
    (local.get $any))

  ;; ---- The window ---------------------------------------------------------------------------

  ;; Appends "true" or "false".
  (func $emitflag (param $on i32)
    (call $emit (select (i32.const 0x0ce0) (i32.const 0x0ce8) (local.get $on))))

  ;; Appends the two characters at $a.
  (func $emit2 (param $a i32)
    (call $emitc (i32.load8_u (local.get $a)))
    (call $emitc (i32.load8_u (i32.add (local.get $a) (i32.const 1)))))

  ;; Writes what the window shows, as JSON text at $out: one gadget, a tracker. See
  ;; the fixed texts above for its parts.
  (func $content
    (local $i i32) (local $r i32) (local $from i32) (local $pos i32) (local $row i32)
    (local.set $pos (call $seenpos))
    (local.set $row (call $seenrow))
    (call $emit (i32.const 0x0840))
    ;; Thirteen rows are in sight, the cursor's in the middle.
    (call $emitn (i32.sub (local.get $row) (i32.const 6)))
    ;; The cursor: in its channel's cell (10 characters apart) the note's three
    ;; characters, or one of the digits at 4, 6, 7 and 8.
    (local.set $from (i32.add (i32.mul (global.get $chan) (i32.const 10))
      (select (i32.const 0) (i32.add (global.get $field) (i32.const 3))
        (i32.eqz (global.get $field)))))
    (if (i32.gt_u (global.get $field) (i32.const 1))
      (then (local.set $from (i32.add (local.get $from) (i32.const 1)))))
    (call $emit (i32.const 0x0880))
    (call $emitn (local.get $from))
    (call $emit (i32.const 0x08a0))
    (call $emitn (i32.add (local.get $from) (select (i32.const 3) (i32.const 1) (i32.eqz (global.get $field)))))
    ;; The figures.
    (call $emit (i32.const 0x08b0))
    (call $emitc (call $hexchar (i32.shr_u (local.get $pos) (i32.const 4))))
    (call $emitc (call $hexchar (i32.and (local.get $pos) (i32.const 15))))
    (call $emit (i32.const 0x08e0))
    (call $emit2 (call $orderat (local.get $pos)))
    (call $emit (i32.const 0x0910))
    (call $emit2 (global.get $LEN))
    (call $emit (i32.const 0x0940))
    (call $emit2 (global.get $SPEED))
    (call $emit (i32.const 0x0970))
    (call $emitn (global.get $sample))
    (call $emit (i32.const 0x09a0))
    (call $emitn (global.get $octave))
    ;; The buttons; those of a mode show whether it is on.
    (call $emit (i32.const 0x09d0))
    (call $emitflag (i32.eq (global.get $mode) (i32.const 1)))
    (call $emit (i32.const 0x0a10))
    (call $emitflag (i32.eq (global.get $mode) (i32.const 2)))
    (call $emit (i32.const 0x0a40))
    (call $emitflag (global.get $edit))
    (call $emit (i32.const 0x0a90))
    (call $emit (i32.const 0x0ac0))
    ;; The status line: the mode, the file, and what was done last.
    (call $emit (i32.const 0x0c80))
    (if (i32.and (global.get $edit) (i32.eqz (global.get $mode)))
      (then (call $emit (i32.const 0x0d30)))
      (else (call $emit (i32.add (i32.const 0x0d00) (i32.shl (global.get $mode) (i32.const 4))))))
    (call $emit (i32.const 0x0ca0))
    (call $emitsafe (global.get $NAME) (global.get $namelen))
    (call $emit (i32.const 0x0ca0))
    (call $emit (global.get $msg))
    ;; The rows, each as it lies in memory, without its line end. Above the first and
    ;; below the last row of the pattern there are none: an empty text.
    (call $emit (i32.const 0x0cb0))
    (loop $rows
      (if (local.get $i) (then (call $emitc (i32.const 44)))) ;; ","
      (call $emitc (i32.const 34)) ;; a quotation mark
      (local.set $r (i32.add (i32.sub (local.get $row) (i32.const 6)) (local.get $i)))
      (if (i32.lt_u (local.get $r) (i32.const 64))
        (then (call $emitsafe (call $rowat (local.get $pos) (local.get $r)) (i32.const 39))))
      (call $emitc (i32.const 34))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $rows (i32.lt_u (local.get $i) (i32.const 13))))
    ;; The level bars.
    (call $emit (i32.const 0x0cc0))
    (local.set $i (i32.const 0))
    (loop $bars
      (if (local.get $i) (then (call $emitc (i32.const 44))))
      (call $emitn (i32.load8_u (i32.add (global.get $SCOPE) (local.get $i))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $bars (i32.lt_u (local.get $i) (i32.const 16))))
    (call $emit (i32.const 0x0cd0)))

  ;; Shows the window as things stand now.
  (func $show
    (global.set $out (global.get $JSON))
    (call $content)
    (drop (call $win_show (global.get $win) (global.get $JSON) (i32.sub (global.get $out) (global.get $JSON)))))

  ;; ---- What the user does ---------------------------------------------------------------------

  ;; The cursor goes down a row, after a key that wrote. Not while a row is played.
  (func $step
    (if (i32.eqz (global.get $mode))
      (then (global.set $row (i32.and (i32.add (global.get $row) (i32.const 1)) (i32.const 63))))))

  ;; Moves the cursor by $by rows, staying inside the pattern. Not while it plays.
  (func $rows (param $by i32)
    (if (i32.eqz (global.get $mode))
      (then (global.set $row (call $clamp (i32.add (global.get $row) (local.get $by)) (i32.const 0) (i32.const 63))))))

  ;; Moves the cursor to the next part of the cell ($by 1) or the one before (-1), and
  ;; on into the neighbouring channel.
  (func $fields (param $by i32)
    (local $at i32)
    ;; All twenty parts of a row in one number, wrapping around at the ends.
    (local.set $at (i32.rem_u
      (i32.add (i32.add (i32.mul (global.get $chan) (i32.const 5)) (global.get $field)) (i32.add (local.get $by) (i32.const 20)))
      (i32.const 20)))
    (global.set $chan (i32.div_u (local.get $at) (i32.const 5)))
    (global.set $field (i32.rem_u (local.get $at) (i32.const 5))))

  ;; A button was pressed; $id is the one letter of its id (see the fixed texts).
  (func $click (param $id i32)
    (if (i32.eq (local.get $id) (i32.const 80)) (then (call $start (i32.const 1)))) ;; P
    (if (i32.eq (local.get $id) (i32.const 76)) (then (call $start (i32.const 2)))) ;; L
    (if (i32.eq (local.get $id) (i32.const 83)) (then (call $stop)))                ;; S
    (if (i32.eq (local.get $id) (i32.const 69))                                     ;; E
      (then (global.set $edit (i32.eqz (global.get $edit)))))
    (if (i32.eq (local.get $id) (i32.const 87)) (then (call $save)))                ;; W
    ;; The small buttons come in pairs, a to l: less and more of one thing each. The
    ;; even ones take away.
    (local.set $id (i32.sub (local.get $id) (i32.const 97)))
    (if (i32.ge_u (local.get $id) (i32.const 12)) (then (return)))
    (call $adjust (i32.shr_u (local.get $id) (i32.const 1))
      (i32.sub (i32.shl (i32.and (local.get $id) (i32.const 1)) (i32.const 1)) (i32.const 1))))

  ;; Changes one of the figures by $by (1 or -1): 0 the position, 1 its pattern, 2 the
  ;; song's length, 3 its speed, 4 the sample for new notes, 5 the octave of the piano.
  (func $adjust (param $what i32) (param $by i32)
    (if (i32.eqz (local.get $what))
      (then (global.set $pos (call $clamp (i32.add (global.get $pos) (local.get $by)) (i32.const 0) (i32.const 31)))))
    (if (i32.eq (local.get $what) (i32.const 1))
      (then (call $nudge (call $orderat (global.get $pos)) (local.get $by) (i32.const 0) (i32.const 15))))
    (if (i32.eq (local.get $what) (i32.const 2))
      (then (call $nudge (global.get $LEN) (local.get $by) (i32.const 1) (i32.const 32))))
    (if (i32.eq (local.get $what) (i32.const 3))
      (then
        (call $nudge (global.get $SPEED) (local.get $by) (i32.const 1) (i32.const 31))
        (global.set $speed (call $hex2 (global.get $SPEED)))))
    (if (i32.eq (local.get $what) (i32.const 4))
      (then (global.set $sample (call $clamp (i32.add (global.get $sample) (local.get $by)) (i32.const 1) (i32.const 8)))))
    (if (i32.eq (local.get $what) (i32.const 5))
      (then (global.set $octave (call $clamp (i32.add (global.get $octave) (local.get $by)) (i32.const 1) (i32.const 5))))))

  ;; 1 if the key of the event is the one named at $s. The event reads
  ;; "key t 0 ArrowUp ArrowUp": the key's name begins at character 8 and a blank follows.
  (func $is (param $s i32) (result i32)
    (local $a i32) (local $c i32)
    (local.set $a (i32.add (global.get $EVENT) (i32.const 8)))
    (loop $next
      (local.set $c (i32.load8_u (local.get $s)))
      (if (i32.eqz (local.get $c))
        (then (return (i32.eq (i32.load8_u (local.get $a)) (i32.const 32)))))
      (if (i32.ne (local.get $c) (i32.load8_u (local.get $a))) (then (return (i32.const 0))))
      (local.set $s (i32.add (local.get $s) (i32.const 1)))
      (local.set $a (i32.add (local.get $a) (i32.const 1)))
      (br $next))
    (unreachable))

  ;; Which note the key of the event is on the piano: half tones from 1, or 0 for none.
  ;; Letters are named "KeyA" to "KeyZ", the digits of the top row "Digit0" to "Digit9".
  (func $piano (result i32)
    (local $a i32) (local $c i32)
    (local.set $a (i32.add (global.get $EVENT) (i32.const 8)))
    ;; "Key" and one letter, then the blank.
    (local.set $c (i32.sub (i32.load8_u (i32.add (local.get $a) (i32.const 3))) (i32.const 65)))
    (if (i32.and
          (i32.and (i32.eq (i32.load8_u (local.get $a)) (i32.const 75)) (i32.lt_u (local.get $c) (i32.const 26)))
          (i32.eq (i32.load8_u (i32.add (local.get $a) (i32.const 4))) (i32.const 32)))
      (then (return (i32.load8_u (i32.add (i32.const 0x0e80) (local.get $c))))))
    ;; "Digit" and one digit, then the blank.
    (local.set $c (i32.sub (i32.load8_u (i32.add (local.get $a) (i32.const 5))) (i32.const 48)))
    (if (i32.and
          (i32.and (i32.eq (i32.load8_u (local.get $a)) (i32.const 68)) (i32.lt_u (local.get $c) (i32.const 10)))
          (i32.eq (i32.load8_u (i32.add (local.get $a) (i32.const 6))) (i32.const 32)))
      (then (return (i32.load8_u (i32.add (i32.const 0x0ea0) (local.get $c))))))
    (i32.const 0))

  ;; The character the key of the event types, or 0 if it types none: what follows the
  ;; blank behind the key's name, if it is one character long.
  (func $typed (result i32)
    (local $a i32)
    (local.set $a (i32.add (global.get $EVENT) (i32.const 8)))
    (block $found
      (loop $next
        (br_if $found (i32.eq (i32.load8_u (local.get $a)) (i32.const 32)))
        (if (i32.eqz (i32.load8_u (local.get $a))) (then (return (i32.const 0))))
        (local.set $a (i32.add (local.get $a) (i32.const 1)))
        (br $next)))
    (if (i32.load8_u (i32.add (local.get $a) (i32.const 2))) (then (return (i32.const 0))))
    (i32.load8_u (i32.add (local.get $a) (i32.const 1))))

  ;; A key that is not one of the named ones: a piano key on the note of a cell, a digit
  ;; on its other parts.
  (func $write
    (local $cell i32) (local $n i32) (local $c i32)
    (local.set $cell (call $cellat))
    (if (i32.eqz (global.get $field))
      (then
        (local.set $n (call $piano))
        (if (i32.eqz (local.get $n)) (then (return)))
        ;; From the half tone to the note's name and octave. The made-up cell is what
        ;; sounds, and in edit mode it is also what is written.
        (local.set $n (i32.sub (local.get $n) (i32.const 1)))
        (call $copy (global.get $CELL)
          (i32.add (i32.const 0x0e60) (i32.shl (i32.rem_u (local.get $n) (i32.const 12)) (i32.const 1)))
          (i32.const 2))
        (i32.store8 (i32.add (global.get $CELL) (i32.const 2))
          (i32.add (i32.const 48) (i32.add (global.get $octave) (i32.div_u (local.get $n) (i32.const 12)))))
        (i32.store8 (i32.add (global.get $CELL) (i32.const 3)) (i32.const 32))
        (i32.store8 (i32.add (global.get $CELL) (i32.const 4)) (i32.add (i32.const 48) (global.get $sample)))
        (drop (call $note (global.get $chan) (global.get $CELL) (i32.const 100) (i32.const 600) (i64.const 0)))
        (if (global.get $edit)
          (then
            (call $copy (local.get $cell) (global.get $CELL) (i32.const 5))
            (call $step)))
        (return)))
    (if (i32.eqz (global.get $edit)) (then (return)))
    (local.set $c (call $typed))
    (local.set $n (call $hexval (local.get $c)))
    (if (i32.lt_s (local.get $n) (i32.const 0)) (then (return)))
    ;; The sample is one digit up to 8; the effect three hex digits, written as capitals.
    (if (i32.eq (global.get $field) (i32.const 1))
      (then
        (if (i32.gt_u (local.get $n) (i32.const 8)) (then (return)))
        (i32.store8 (i32.add (local.get $cell) (i32.const 4)) (call $hexchar (local.get $n))))
      (else
        (i32.store8 (i32.add (local.get $cell) (i32.add (global.get $field) (i32.const 4))) (call $hexchar (local.get $n)))))
    (call $step))

  ;; Empties what the cursor is on: the note with its sample, the sample, or the effect.
  (func $erase
    (local $cell i32)
    (if (i32.eqz (global.get $edit)) (then (return)))
    (local.set $cell (call $cellat))
    (if (i32.eqz (global.get $field))
      (then (call $copy (local.get $cell) (i32.const 0x0e00) (i32.const 5))))
    (if (i32.eq (global.get $field) (i32.const 1))
      (then (i32.store8 (i32.add (local.get $cell) (i32.const 4)) (i32.const 48))))
    (if (i32.gt_u (global.get $field) (i32.const 1))
      (then (call $copy (i32.add (local.get $cell) (i32.const 6)) (i32.const 0x0e06) (i32.const 3))))
    (call $step))

  ;; A key was pressed in the pattern.
  (func $key
    (if (call $is (i32.const 0x0ec0)) (then (call $rows (i32.const -1)) (return)))
    (if (call $is (i32.const 0x0ed0)) (then (call $rows (i32.const 1)) (return)))
    (if (call $is (i32.const 0x0ee0)) (then (call $fields (i32.const -1)) (return)))
    (if (call $is (i32.const 0x0ef0)) (then (call $fields (i32.const 1)) (return)))
    (if (call $is (i32.const 0x0f00)) (then (call $rows (i32.const -16)) (return)))
    (if (call $is (i32.const 0x0f10)) (then (call $rows (i32.const 16)) (return)))
    (if (call $is (i32.const 0x0f20)) (then (call $rows (i32.const -64)) (return)))
    (if (call $is (i32.const 0x0f28)) (then (call $rows (i32.const 64)) (return)))
    (if (call $is (i32.const 0x0f30)) ;; Space
      (then
        (if (global.get $mode)
          (then (call $stop))
          (else (global.set $edit (i32.eqz (global.get $edit)))))
        (return)))
    (if (i32.or (call $is (i32.const 0x0f38)) (call $is (i32.const 0x0f40))) ;; Enter
      (then
        ;; Character 6 of the event is 1 when Shift was held.
        (call $start (select (i32.const 1) (i32.const 2)
          (i32.eq (i32.load8_u (i32.add (global.get $EVENT) (i32.const 6))) (i32.const 49))))
        (return)))
    (if (call $is (i32.const 0x0f50)) (then (call $stop) (return)))
    (if (i32.or (call $is (i32.const 0x0f58)) (call $is (i32.const 0x0f60)))
      (then (call $erase) (return)))
    (call $write))

  ;; A row was pressed with the mouse: "pick t <row> <cell>", row 0 to 12 of those in
  ;; sight, cell 1 to 4 for the channels (0 is the row's number).
  (func $pick
    (local $a i32) (local $r i32) (local $c i32)
    (local.set $a (i32.add (global.get $EVENT) (i32.const 7)))
    (block $done
      (loop $digits
        (local.set $c (i32.sub (i32.load8_u (local.get $a)) (i32.const 48)))
        (br_if $done (i32.ge_u (local.get $c) (i32.const 10)))
        (local.set $r (i32.add (i32.mul (local.get $r) (i32.const 10)) (local.get $c)))
        (local.set $a (i32.add (local.get $a) (i32.const 1)))
        (br $digits)))
    (call $rows (i32.sub (local.get $r) (i32.const 6)))
    (local.set $c (i32.sub (i32.load8_u (i32.add (local.get $a) (i32.const 1))) (i32.const 49)))
    (if (i32.lt_u (local.get $c) (i32.const 4))
      (then
        (global.set $chan (local.get $c))
        (global.set $field (i32.const 0)))))

  ;; Acts on the event at $EVENT. Returns 0 when the window was closed.
  (func $handle (result i32)
    (local $c i32)
    (global.set $msg (i32.const 0x0d40))
    (local.set $c (i32.load8_u (global.get $EVENT)))
    (if (i32.eq (local.get $c) (i32.const 107)) (then (call $key)))  ;; "key ..."
    (if (i32.eq (local.get $c) (i32.const 112)) (then (call $pick))) ;; "pick ..."
    (if (i32.eq (local.get $c) (i32.const 99))                       ;; "click X" or "close"
      (then
        (if (i32.eq (i32.load8_u (i32.add (global.get $EVENT) (i32.const 2))) (i32.const 111))
          (then (return (i32.const 0))))
        (call $click (i32.load8_u (i32.add (global.get $EVENT) (i32.const 6))))))
    (i32.const 1))

  ;; ---- The program -----------------------------------------------------------------------------

  ;; The system calls _start, and the program ends when it returns.
  (func (export "_start")
    (local $now i64) (local $wait i64) (local $next i64) (local $timeout i32) (local $used i32) (local $full i32)
    (call $synth)
    (call $name)
    (call $load)

    ;; The window: its description is the content inside a few words more.
    (global.set $out (global.get $JSON))
    (call $emit (i32.const 0x0800))
    (call $content)
    (call $emitc (i32.const 125)) ;; "}"
    (if (call $win_open (global.get $JSON) (i32.sub (global.get $out) (global.get $JSON)) (global.get $RESULT))
      (then (return)))
    (global.set $win (i32.load (global.get $RESULT)))

    (loop $forever
      ;; Stopped, the program waits for the user for as long as it takes. Playing, it
      ;; keeps time. A row lasts $speed ticks of 20 milliseconds, counted from when the
      ;; last was due, not from when it was played, so that being late does not add up.
      ;;
      ;; The notes of a row are handed over a quarter of a second before the row is due,
      ;; together with the time of day at which they are to sound. The sound system sets
      ;; them on its own clock, so nothing that keeps the screen busy in between, this
      ;; program's own window least of all, makes a note late. The row then waits in
      ;; the queue, and the window shows it when it sounds. Each turn of this loop hands
      ;; over one row at most, shows what has arrived, and waits for what comes next.
      (local.set $timeout (i32.const -1))
      (if (global.get $mode)
        (then
          (local.set $now (call $now))
          ;; Far behind, as after the computer slept: begin counting anew. A little
          ;; behind, the rows that follow come sooner and make it up.
          (if (i64.lt_u (i64.add (global.get $due) (i64.const 500)) (local.get $now))
            (then (global.set $due (local.get $now))))
          (local.set $full (i32.ge_u (i32.sub (global.get $qtail) (global.get $qhead)) (i32.const 16)))
          (if (i32.and (i32.eqz (local.get $full))
                (i64.ge_u (i64.add (local.get $now) (i64.const 250)) (global.get $due)))
            (then
              (if (global.get $fresh)
                (then (global.set $fresh (i32.const 0)))
                (else (call $advance)))
              ;; $due is counted on a clock that only runs forward; the time of day is
              ;; as far from now as $due is.
              (call $playrow (select
                (i64.sub (i64.add (call $today) (global.get $due)) (local.get $now))
                (i64.const 0)
                (i64.gt_u (global.get $due) (local.get $now))))
              (call $enqueue)
              (global.set $due (i64.add (global.get $due)
                (i64.extend_i32_u (i32.mul (global.get $speed) (i32.const 20)))))
              (local.set $now (call $now))))
          (if (call $arrived (local.get $now))
            (then
              (call $show)
              (local.set $now (call $now))))
          ;; What comes next: the moment to hand over the next row, or, if that is
          ;; sooner or the queue has no room, the moment its oldest row sounds.
          (local.set $wait (i64.sub (i64.sub (global.get $due) (i64.const 250)) (local.get $now)))
          (if (i32.ne (global.get $qhead) (global.get $qtail))
            (then
              (local.set $next (i64.sub (i64.load (call $queued (global.get $qhead))) (local.get $now)))
              (if (i32.or (local.get $full) (i64.lt_s (local.get $next) (local.get $wait)))
                (then (local.set $wait (local.get $next))))))
          (local.set $timeout (i32.const 0))
          (if (i64.gt_s (local.get $wait) (i64.const 0))
            (then (local.set $timeout (i32.wrap_i64 (local.get $wait)))))))

      ;; What happened is written at $EVENT, and how long it is at $RESULT: nothing, if
      ;; the time ran out first.
      (if (call $win_event (global.get $win) (global.get $EVENT) (i32.const 250) (global.get $RESULT) (local.get $timeout))
        (then (return)))
      (local.set $used (i32.load (global.get $RESULT)))
      (if (local.get $used)
        (then
          (i32.store8 (i32.add (global.get $EVENT) (local.get $used)) (i32.const 0))
          (if (i32.eqz (call $handle)) (then (return)))
          (call $show)))
      (br $forever))))
