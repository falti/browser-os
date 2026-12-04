# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Browser OS: a sandboxed operating system in the style of the Commodore Amiga Workbench that runs entirely in the browser.

## Commands

TypeScript, Vite and Vitest, managed with npm. No UI framework and no linter yet; `typecheck` is the only static check.

- `npm run dev` — dev server
- `npm run build` — type check, then production build into `dist/`
- `npm run typecheck` — `tsc --noEmit`
- `npm test` — all tests once; `npm run test:watch` to watch
- `npx vitest run tests/filesystem.test.ts` — one file; add `-t "rename"` to filter by test name

## Architecture

Layers, each usable and testable without the one above it:

1. **Storage backend** (`src/storage/backend.ts`): a synchronous string key-value interface. `LocalStorageBackend` persists; `MemoryBackend` backs `RAM:` and the tests.
2. **Filesystem** (`src/fs/`): `Volume` is one disk, storing one key per inode (`bos:fs:<volume>:i:<id>`), one per file's contents (`:d:<id>`) and a `:meta` key. It caches nothing, so tabs sharing localStorage stay consistent. `FileSystem` holds the mounted volumes and takes absolute AmigaDOS paths (`Work:Projects/Notes.txt`); `resolvePath()` in `path.ts` turns relative input plus a current directory into one. Names are case-insensitive and case-preserving. File contents are strings. Failures throw `FsError` with a `code`.
3. **Shell core** (`src/shell/`): no DOM. `Shell` holds a current directory and `run(line)` returns `{ output, ok, clear }`. `tokenize.ts` splits a line the AmigaDOS way (quotes, `*` escapes, `;` comments); `shell.ts` handles `>`/`>>` redirection and turns `FsError`/`ShellError` into output text; `commands.ts` holds the command table and the Unix aliases. A command gets a context (`fs`, `cwd`, `print`, `clear`) and its argument tokens; to add one, add an entry to `COMMANDS`. `execute` runs a script file line by line through `ctx.runScript()`, stopping at the first failing line; scripts nest up to 8 deep. `history.ts` is the up/down-arrow command history, also DOM-free; the window owns line editing.
4. **UI** (`src/ui/`): plain DOM, no framework. `desktop.ts` builds the screen (title bar with free space, desktop area); `shell-window.ts` builds a window around one `Shell` (scrollback, command line, history keys). Static chrome is set with `innerHTML`; anything typed or printed must go in as text nodes.
5. **Boot** (`src/boot.ts`): mounts the standard volumes `System:`, `Work:` (localStorage) and `RAM:` (memory), then `src/seed.ts` fills each persistent volume once, the first time it is seen empty; a `bos:seeded:<volume>` key records that, so deleted seed files stay deleted. Every Shell window runs `System:S/Startup-Sequence` when it opens, if the file exists. `src/main.ts` loads the styles, mounts the desktop and exposes `bos.fs` and `bos.shell` on the console.

Styling comes from the Workbench Retro design system, copied into `src/styles/workbench-retro/`: `bundle.css` is the system's stylesheet and stays unmodified (re-copy it to update), `tokens.css` holds its tokens as CSS variables plus the Unifont pixel font (SIL OFL, licence beside it). Browser OS's own layout rules go in `src/styles/app.css`. Use the system's classes (`window`, `gadget`, `shell`, `btn`, `gt-*`, `wb-icon`, ...) before writing new CSS.

Not built yet: a window manager (the window gadgets are disabled, windows don't move), menus and icons. Keep the filesystem API close to WASI's shape (read, write, readdir, stat, unlink, rename) so WASM programs can be given access to it later.

Tests live in `tests/` and run in Node against `MemoryBackend` or a fake `Storage`; they need no browser.
