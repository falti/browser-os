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
3. **Shell core** (`src/shell/`): no DOM. `Shell` holds a current directory and `run(line)` returns `{ output, ok, clear }`. `tokenize.ts` splits a line the AmigaDOS way (quotes, `*` escapes, `;` comments); `shell.ts` handles `>`/`>>` redirection and turns `FsError`/`ShellError` into output text; `commands.ts` holds the command table and the Unix aliases. A command gets a context (`fs`, `cwd`, `print`, `clear`) and its argument tokens; to add one, add an entry to `COMMANDS`. `newshell`, `endshell` and `ed` call the optional `host` passed to `Shell` and fail politely without one. `execute` runs a script file line by line through `ctx.runScript()`, stopping at the first failing line; scripts nest up to 8 deep. `history.ts` is the up/down-arrow command history, also DOM-free; the window owns line editing.
4. **UI** (`src/ui/`): plain DOM, no framework. Static chrome is set with `innerHTML`; anything typed or printed must go in as text nodes.
   - `window-stack.ts`: the DOM-free half of the window manager, unit tested: `fitRect`/`moveRect`/`resizeRect` keep windows inside the desktop area, `WindowStack` holds the depth order.
   - `window-manager.ts`: `WindowManager.open({ title, content, onFocus, canClose, onClose, ... })` wraps any element in a window. `canClose` can veto a close the user asked for (gadget or menu); `close()` on the returned handle never asks. It owns dragging (title bar), resizing (corner gadget), the close, zoom and depth gadgets, click-to-front and the active window. Depth is z-index only, because reordering the DOM would drop the keyboard focus. New kinds of window should go through it rather than build their own chrome.
   - `menu.ts`: `mountMenuBar(root, bar, menus)` turns the screen title bar into Intuition-style menus. Holding the right mouse button anywhere shows the strip and releasing over an item chooses it; a short right click, or a click or Enter on the title bar, keeps the strip open for clicks, arrow keys and Escape. Alt plus a letter stands in for the Amiga key; `findShortcut()` is the DOM-free part and is unit tested. A menu is data (`{ title, items }`); an item has `label`, `run`, and optionally `shortcut` and `enabled()`, which is asked each time the menu opens. Pick shortcut letters that Option does not need for a common symbol on a German Mac keyboard (so not L, N or E). The menus are global, not per window.
   - `shell-view.ts`: the inside of a Shell window (scrollback, command line, history keys) around one `Shell`.
   - `disk-usage.ts`: how disk figures are worded, DOM-free and unit tested: kilobytes rather than megabytes, because the disks are a megabyte or two and megabytes would hide every change; `diskSummary()` is one disk in the screen title bar ("Work: 3% full, 1,986K free").
   - `about.ts`: the inside of the About window (version, a table of the disks); `refresh()` re-reads the disks.
   - `drawer-model.ts`: the DOM-free half of the file manager, unit tested: `listDrawer()` (drawers first, then files), `childPath`/`parentPath`/`baseName`/`samePath`, `nameProblem()` for names typed into a requester, `dropAction()` (what dropping an icon on a drawer means: move within a disk, copy onto another, refuse a drawer into itself) and `movedPath()`.
   - `trash.ts`: the Trashcan, DOM-free and unit tested. As on the Amiga each disk keeps its trash in a `Trashcan` drawer at its root, made on demand, so throwing away is a rename and never crosses disks. `moveToTrash()` numbers a name the trash already has (`freeName()`), `listTrash()` and `emptyTrash()` cover all disks. `TRASH_TARGET` is the `data-drop-path` of the desktop Trashcan and its window; it is deliberately not a path.
   - `icon.ts`: `createIcon(target, selection)` makes a Workbench icon (disk, drawer, file, shell or trash glyph). One click or the Tab key selects, a double click, Enter or a tap opens. `IconSelection` is the one selected icon on the whole screen, which the Icons menu acts on.
   - `icon-drag.ts`: `makeDraggable(icon, onDrop)` drags an icon with pointer events (mouse and pen, not touch): a ghost copy follows the pointer and the element under it that carries `data-drop-path` is marked with `drop-target`. Disk and drawer icons and drawer views carry that attribute, so a new drop target only needs to set it.
   - `drawer-view.ts`: the inside of a drawer window, one icon per entry of the `list()` it is given (a drawer, or all trash drawers for the Trashcan window). `refresh()` re-reads the drawer, rebuilds the icons only when the listing changed, and returns false when the drawer is gone.
   - `requester.ts`: the inside of a requester window: a question, optionally a text field, Ok and Cancel. `onOk` returns a message to keep the requester open with an error.
   - `editor.ts`: the inside of a text editor window, a plain textarea; Ctrl+S or Cmd+S saves.
   - `desktop.ts`: builds the screen (title bar with free space, a desktop icon per disk plus the Shell and the Trashcan, window area), defines the menus, and opens Shell, drawer, Trashcan, editor, requester and About windows. It gives each `Shell` a `host` so `newshell` and `endshell` can reach the window system, hands out process numbers, and caps open Shells at 8. The Window menu acts on the active window through `WindowManager` (`zoomActive`, `changeActiveDepth`, `closeActive`, `cleanUp`; `activeWindow` tells which one it is). `update()` runs after every Shell command, every requester and on `storage` events from other tabs: it redraws the disk figures in the title bar and the About window and refreshes every drawer window, closing those whose drawer is gone. Each drawer and each file has at most one window. After a move or rename, `relocate()` makes open editors follow their files. Files open in the editor, from a drawer, the Editor menu or `ed <file>`; `desktop.ts` keeps each editor's path and last saved text, marks unsaved changes with `*` in the title, asks before closing a changed text, and warns before the page is left. Filesystem errors from the file manager are shown in a requester via `attempt()` and `ask()`.

5. **Boot** (`src/boot.ts`): mounts the standard volumes `System:`, `Work:` (localStorage) and `RAM:` (memory), then `src/seed.ts` fills each persistent volume once, the first time it is seen empty; a `bos:seeded:<volume>` key records that, so deleted seed files stay deleted. Every Shell window runs `System:S/Startup-Sequence` when it opens, if the file exists. `src/main.ts` loads the styles, mounts the desktop and exposes `bos.fs` on the console.

Styling comes from the Workbench Retro design system, copied into `src/styles/workbench-retro/`: `bundle.css` is the system's stylesheet and stays unmodified (re-copy it to update), `tokens.css` holds its tokens as CSS variables plus the Unifont pixel font (SIL OFL, licence beside it). Browser OS's own layout rules go in `src/styles/app.css`. Use the system's classes (`window`, `gadget`, `shell`, `btn`, `gt-*`, `wb-icon`, ...) before writing new CSS.

Not built yet: submenus and checkmark items, in the file manager selecting several icons, copying within one disk, dragging by touch and placing icons freely, a "put back" for the Trashcan (drag the icon out instead), in the editor undo beyond the browser's own, search, and noticing that a file changed on disk while open, keyboard control for moving and resizing windows, and remembering window positions across reloads. Keep the filesystem API close to WASI's shape (read, write, readdir, stat, unlink, rename) so WASM programs can be given access to it later.

Tests live in `tests/` and run in Node against `MemoryBackend` or a fake `Storage`; they need no browser.
