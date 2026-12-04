import { byteChar, describeCursor, HexBuffer, hexByte, hexOffset, ROW } from './hex-model';

export interface HexView {
  readonly element: HTMLElement;
  /** The bytes as they stand in the window. */
  readonly bytes: Uint8Array;
  /** True when the bytes were changed since they were loaded or last marked as saved. */
  readonly changed: boolean;
  markSaved(): void;
  focus(): void;
}

export interface HexOptions {
  /** Called after every change to the bytes. */
  onInput(): void;
  /** Called for Ctrl+S, or Cmd+S on a Mac. */
  onSave(): void;
}

/** The height of one row in pixels; `.hex-row` in app.css must agree. */
const ROW_HEIGHT = 20;

/**
 * The inside of a hex editor window: the bytes of a file, sixteen to a row, as hexadecimal
 * numbers and as characters, with a status line below.
 *
 * Only the rows in sight are in the document, so a file of a megabyte is as quick as a small
 * one. Everything shown is put in as text.
 */
export function createHexView(bytes: Uint8Array, options: HexOptions): HexView {
  const buffer = new HexBuffer(bytes);

  const element = document.createElement('div');
  element.className = 'hex-view';

  const scroller = document.createElement('div');
  scroller.className = 'hex-rows';
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'textbox');
  scroller.setAttribute('aria-multiline', 'true');
  scroller.setAttribute('aria-label', 'Bytes');
  const sheet = document.createElement('div');
  sheet.className = 'hex-sheet';
  scroller.append(sheet);

  const bar = document.createElement('div');
  bar.className = 'hex-bar gt-row';
  const status = document.createElement('span');
  status.className = 'hex-status';
  status.setAttribute('aria-live', 'polite');
  const insertLabel = document.createElement('label');
  insertLabel.className = 'hex-insert';
  const insertBox = document.createElement('input');
  insertBox.type = 'checkbox';
  insertBox.className = 'gt-check';
  insertLabel.append(insertBox, 'Insert');
  bar.append(status, insertLabel);
  element.append(scroller, bar);

  /** Rows in the file, counting the place behind the last byte. */
  const rowCount = () => Math.floor(buffer.length / ROW) + 1;
  const rowsInSight = () => Math.max(1, Math.floor(scroller.clientHeight / ROW_HEIGHT));

  const cell = (className: string, text: string, index: number) => {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    span.dataset.index = String(index);
    return span;
  };

  function draw(): void {
    sheet.style.height = `${rowCount() * ROW_HEIGHT}px`;
    const first = Math.max(0, Math.floor(scroller.scrollTop / ROW_HEIGHT) - 1);
    const last = Math.min(rowCount() - 1, first + rowsInSight() + 2);
    const rows: HTMLElement[] = [];
    for (let row = first; row <= last; row++) {
      const line = document.createElement('div');
      line.className = 'hex-row';
      line.style.top = `${row * ROW_HEIGHT}px`;
      const offset = document.createElement('span');
      offset.className = 'hex-offset';
      offset.textContent = hexOffset(row * ROW);
      const numbers = document.createElement('span');
      numbers.className = 'hex-numbers';
      const chars = document.createElement('span');
      chars.className = 'hex-chars';
      for (let index = row * ROW; index < (row + 1) * ROW; index++) {
        const byte = buffer.byte(index);
        // The place behind the last byte is drawn too: the cursor can stand there.
        if (byte === undefined && index > buffer.length) break;
        const number = cell('hex-byte', byte === undefined ? '  ' : hexByte(byte), index);
        const char = cell('hex-char', byte === undefined ? ' ' : byteChar(byte), index);
        if (index === buffer.cursor) {
          number.classList.add('hex-cursor', ...(buffer.pane === 'hex' ? ['hex-cursor--active'] : []));
          char.classList.add('hex-cursor', ...(buffer.pane === 'text' ? ['hex-cursor--active'] : []));
          if (buffer.midByte) number.classList.add('hex-cursor--half');
        }
        numbers.append(number);
        chars.append(char);
      }
      line.append(offset, numbers, chars);
      rows.push(line);
    }
    sheet.replaceChildren(...rows);
    status.textContent = describeCursor(buffer);
    insertBox.checked = buffer.insert;
  }

  /** Scrolls just far enough for the cursor's row to be in sight. */
  function reveal(): void {
    const top = Math.floor(buffer.cursor / ROW) * ROW_HEIGHT;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + ROW_HEIGHT > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = top + ROW_HEIGHT - scroller.clientHeight;
    }
  }

  const changed = () => {
    reveal();
    draw();
    options.onInput();
  };
  const moved = () => {
    reveal();
    draw();
  };

  scroller.addEventListener('scroll', draw);
  new ResizeObserver(draw).observe(scroller);

  scroller.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-index]') : null;
    if (!target) return;
    buffer.pane = target.classList.contains('hex-char') ? 'text' : 'hex';
    buffer.moveTo(Number(target.dataset.index));
    // Drawing replaces the very element that was pressed, so the browser is not left to
    // decide where the keyboard goes: it is taken by hand.
    event.preventDefault();
    scroller.focus({ preventScroll: true });
    draw();
  });

  insertBox.addEventListener('change', () => {
    buffer.insert = insertBox.checked;
    scroller.focus();
  });

  scroller.addEventListener('keydown', (event) => {
    const command = event.ctrlKey || event.metaKey;
    if (command && !event.altKey && event.code === 'KeyS') {
      event.preventDefault(); // not the browser's "save page"
      options.onSave();
      return;
    }
    const moves: Record<string, () => void> = {
      ArrowLeft: () => buffer.move(-1),
      ArrowRight: () => buffer.move(1),
      ArrowUp: () => buffer.move(-ROW),
      ArrowDown: () => buffer.move(ROW),
      PageUp: () => buffer.move(-ROW * rowsInSight()),
      PageDown: () => buffer.move(ROW * rowsInSight()),
      Home: () => buffer.moveToEdge(false, command),
      End: () => buffer.moveToEdge(true, command),
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      move();
      moved();
    } else if (event.key === 'Tab' && !event.shiftKey && !command && !event.altKey && buffer.pane === 'hex') {
      // From the numbers to the characters; from there Tab goes on to the next gadget, and
      // Shift+Tab leads back, so the keyboard is never caught here.
      event.preventDefault();
      buffer.pane = 'text';
      draw();
    } else if (event.key === 'Tab' && event.shiftKey && buffer.pane === 'text') {
      event.preventDefault();
      buffer.pane = 'hex';
      draw();
    } else if (event.key === 'Insert') {
      event.preventDefault();
      buffer.insert = !buffer.insert;
      draw();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (event.key === 'Delete' ? buffer.remove() : buffer.removeBefore()) changed();
    } else if (event.key.length === 1 && !command && !event.altKey) {
      // Every plain key is ours, also one that means nothing: it must not scroll the page.
      event.preventDefault();
      if (buffer.type(event.key)) changed();
    }
  });

  draw();

  return {
    element,
    get bytes() {
      return buffer.bytes();
    },
    get changed() {
      return buffer.changed;
    },
    markSaved: () => buffer.markSaved(),
    focus: () => scroller.focus({ preventScroll: true }),
  };
}
