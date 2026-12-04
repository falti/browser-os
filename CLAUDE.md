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
3. **Shell core** (`src/shell/`): no DOM. `Shell` holds a current directory and `run(line)` returns `{ output, ok, clear }`. `tokenize.ts` splits a line the AmigaDOS way (quotes, `*` escapes, `;` comments); `shell.ts` handles `>`/`>>` redirection and turns `FsError`/`ShellError` into output text; `commands.ts` holds the command table and the Unix aliases. A command gets a context (`fs`, `cwd`, `print`, `clear`) and its argument tokens; to add one, add an entry to `COMMANDS`. History and line editing belong to the window, not here.
4. **Boot** (`src/boot.ts`): mounts the standard volumes `System:`, `Work:` (localStorage) and `RAM:` (memory). `src/main.ts` exposes `bos.fs`, `bos.shell` and `bos.run(line)` on the console until a shell window exists.

Not built yet: the shell window and the desktop. Keep the filesystem API close to WASI's shape (read, write, readdir, stat, unlink, rename) so WASM programs can be given access to it later.

Tests live in `tests/` and run in Node against `MemoryBackend` or a fake `Storage`; they need no browser.
