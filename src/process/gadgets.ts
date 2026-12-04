/**
 * What a program's window can show. A program cannot touch the screen; it describes the
 * inside of its window as data, a list of gadgets, and the window system draws that.
 * The description comes out of the sandbox, so it is checked here, piece by piece, and what
 * is handed on contains nothing but what these types say.
 */
export type Gadget =
  | { type: 'text'; text: string }
  | { type: 'button'; id: string; label: string }
  /** A line of text to type. Without `value` the field keeps what the user typed. */
  | { type: 'input'; id: string; label: string; value?: string }
  | { type: 'textarea'; id: string; label: string; value?: string; rows: number }
  | { type: 'checkbox'; id: string; label: string; checked?: boolean }
  /** Gadgets side by side. Rows do not nest. */
  | { type: 'row'; children: Gadget[] }
  | TrackerGadget;

/** A button of a tracker; `pressed` shows it held down, as for a mode that is on. */
export interface TrackerButton {
  id: string;
  label: string;
  pressed: boolean;
}

/**
 * The face of a music tracker: a panel of figures and buttons, a pattern of rows with a
 * cursor, and level bars. It shows what it is given and reports the keys pressed in it;
 * what a key means is the program's business.
 */
export interface TrackerGadget {
  type: 'tracker';
  id: string;
  /** The figures of the panel, one line each. */
  lcd: { label: string; value: string }[];
  /** The buttons beside the figures, and the smaller ones in two columns at the right. */
  controls: TrackerButton[];
  menu: TrackerButton[];
  /** A line of fields below the panel; the last takes the room that is left. */
  status: string[];
  /**
   * The rows in sight. A row is its cells with "|" between them; an empty text is a row
   * that is not there, as above the first of a pattern. The view numbers them from `first`.
   */
  rows: string[];
  first: number;
  /** Which of `rows` is the one being played or edited; -1 for none. */
  current: number;
  /** The characters of one row the cursor is on: `from` up to, not including, `to`. */
  cursor?: { row: number; from: number; to: number };
  /** Level bars, 0 to 100, shared out evenly over four boxes. */
  scope: number[];
}

/** What a new window is like. */
export interface WindowSpec {
  title: string;
  width: number;
  height: number;
  content: Gadget[];
}

/** What a window tells its program. `values` are the fields and checkboxes by id, as they stand. */
export type WindowEvent =
  | { type: 'click' | 'enter'; id: string; values: Record<string, string | boolean> }
  /**
   * A key pressed in a tracker: `key` is what it types ("a", "ArrowUp"), `code` which key of
   * the keyboard it is, whatever the layout ("KeyA"), as a tracker needs for its piano keys.
   */
  | { type: 'key'; id: string; key: string; code: string; shift: boolean; values: Record<string, string | boolean> }
  /** A press on a row of a tracker: which of its rows, and which cell (0 is the number). */
  | { type: 'pick'; id: string; row: number; cell: number; values: Record<string, string | boolean> }
  /** The window is gone: the user closed it, or the program did. Every later wait gets this too. */
  | { type: 'close' };

/** Thrown for a description that cannot be shown; the program gets the message. */
export class GadgetError extends Error {
  readonly code = 'bad-call';

  constructor(message: string) {
    super(message);
    this.name = 'GadgetError';
  }
}

export const MAX_GADGETS = 200;
const MAX_TEXT = 10_000;
const MAX_FIELD = 100_000;
const MAX_ID = 64;
const MAX_TITLE = 80;
export const MAX_TRACKER_ROWS = 64;
const MAX_TRACKER_ROW = 120;
const MAX_TRACKER_BUTTONS = 16;
const MAX_TRACKER_LCD = 8;
const MAX_TRACKER_STATUS = 6;
const MAX_TRACKER_SCOPE = 32;
const MAX_LABEL = 40;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function string(value: unknown, what: string, max: number, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string') throw new GadgetError(`${what} must be a string`);
  if (value.length > max) throw new GadgetError(`${what} is too long`);
  return value;
}

function number(value: unknown, what: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new GadgetError(`${what} must be a number`);
  return Math.round(Math.min(max, Math.max(min, value)));
}

/** Checks the inside of a window: a list of gadgets, where a bare string is a line of text. */
export function parseContent(value: unknown): Gadget[] {
  if (!Array.isArray(value)) throw new GadgetError('The content of a window must be a list of gadgets');
  const ids = new Set<string>();
  let count = 0;

  const id = (raw: unknown, type: string): string => {
    const text = string(raw, `The id of a ${type}`, MAX_ID);
    if (text === '') throw new GadgetError(`A ${type} needs an id`);
    if (ids.has(text)) throw new GadgetError(`The id "${text}" is used twice`);
    ids.add(text);
    return text;
  };

  const list = (raw: unknown, what: string, max: number): unknown[] => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new GadgetError(`${what} of a tracker must be a list`);
    if (raw.length > max) throw new GadgetError(`${what} of a tracker: at most ${max}`);
    return raw;
  };
  const whole = (raw: unknown, what: string, min: number, max: number, fallback: number): number => {
    if (raw !== undefined && !Number.isInteger(raw)) throw new GadgetError(`${what} must be a whole number`);
    return number(raw, what, min, max, fallback);
  };
  const buttons = (raw: unknown, what: string): TrackerButton[] =>
    list(raw, what, MAX_TRACKER_BUTTONS).map((item) => {
      if (!isRecord(item)) throw new GadgetError(`${what} of a tracker must be buttons`);
      if (item.pressed !== undefined && typeof item.pressed !== 'boolean') {
        throw new GadgetError('The pressed of a button must be true or false');
      }
      return { id: id(item.id, 'button'), label: string(item.label, 'The label of a button', MAX_LABEL), pressed: item.pressed === true };
    });
  const tracker = (raw: Record<string, unknown>): TrackerGadget => {
    const rows = list(raw.rows, 'The rows', MAX_TRACKER_ROWS).map((row) => string(row, 'A row of a tracker', MAX_TRACKER_ROW));
    const made: TrackerGadget = {
      type: 'tracker',
      id: id(raw.id, 'tracker'),
      lcd: list(raw.lcd, 'The figures', MAX_TRACKER_LCD).map((item) => {
        if (!isRecord(item)) throw new GadgetError('A figure of a tracker must be an object');
        return { label: string(item.label, 'The label of a figure', MAX_LABEL), value: string(item.value, 'The value of a figure', MAX_LABEL) };
      }),
      controls: buttons(raw.controls, 'The controls'),
      menu: buttons(raw.menu, 'The menu'),
      status: list(raw.status, 'The status', MAX_TRACKER_STATUS).map((item) => string(item, 'A status of a tracker', MAX_TRACKER_ROW)),
      rows,
      first: whole(raw.first, 'The first row', -MAX_TRACKER_ROWS, 9999, 0),
      current: whole(raw.current, 'The current row', -1, MAX_TRACKER_ROWS - 1, -1),
      scope: list(raw.scope, 'The scope', MAX_TRACKER_SCOPE).map((level) => {
        if (typeof level !== 'number') throw new GadgetError('A level of a tracker must be a number');
        return number(level, 'A level', 0, 100, 0);
      }),
    };
    if (raw.cursor !== undefined) {
      if (!isRecord(raw.cursor)) throw new GadgetError('The cursor of a tracker must be an object');
      const from = whole(raw.cursor.from, 'The cursor', 0, MAX_TRACKER_ROW, 0);
      made.cursor = {
        row: whole(raw.cursor.row, 'The row of the cursor', 0, MAX_TRACKER_ROWS - 1, 0),
        from,
        to: Math.max(from, whole(raw.cursor.to, 'The cursor', 0, MAX_TRACKER_ROW, from + 1)),
      };
    }
    return made;
  };

  const gadget = (raw: unknown, inRow: boolean): Gadget => {
    if (++count > MAX_GADGETS) throw new GadgetError('Too many gadgets in one window');
    if (typeof raw === 'string') return { type: 'text', text: string(raw, 'Text', MAX_TEXT) };
    if (!isRecord(raw)) throw new GadgetError('A gadget must be an object or a string');
    switch (raw.type) {
      case 'text':
        return { type: 'text', text: string(raw.text, 'Text', MAX_TEXT) };
      case 'button':
        return { type: 'button', id: id(raw.id, 'button'), label: string(raw.label, 'The label of a button', MAX_TEXT) };
      case 'input': {
        const field: Gadget = { type: 'input', id: id(raw.id, 'input'), label: string(raw.label, 'The label of an input', MAX_TEXT, '') };
        if (raw.value !== undefined) field.value = string(raw.value, 'The value of an input', MAX_TEXT);
        return field;
      }
      case 'textarea': {
        const field: Gadget = {
          type: 'textarea',
          id: id(raw.id, 'textarea'),
          label: string(raw.label, 'The label of a textarea', MAX_TEXT, ''),
          rows: number(raw.rows, 'The rows of a textarea', 2, 40, 6),
        };
        if (raw.value !== undefined) field.value = string(raw.value, 'The value of a textarea', MAX_FIELD);
        return field;
      }
      case 'checkbox': {
        const box: Gadget = { type: 'checkbox', id: id(raw.id, 'checkbox'), label: string(raw.label, 'The label of a checkbox', MAX_TEXT) };
        if (raw.checked !== undefined) {
          if (typeof raw.checked !== 'boolean') throw new GadgetError('The checked of a checkbox must be true or false');
          box.checked = raw.checked;
        }
        return box;
      }
      case 'row':
        if (inRow) throw new GadgetError('A row cannot be inside a row');
        if (!Array.isArray(raw.children)) throw new GadgetError('The children of a row must be a list of gadgets');
        return { type: 'row', children: raw.children.map((child) => gadget(child, true)) };
      case 'tracker':
        if (inRow) throw new GadgetError('A tracker cannot be inside a row');
        return tracker(raw);
      default:
        throw new GadgetError(`${typeof raw.type === 'string' ? `"${raw.type.slice(0, 20)}"` : 'That'} is not a kind of gadget`);
    }
  };

  return value.map((raw) => gadget(raw, false));
}

/** Checks a window title. */
export function parseTitle(value: unknown, fallback?: string): string {
  return string(value, 'The title', MAX_TITLE, fallback);
}

/** Checks the description of a new window. Sizes are kept within what a screen can show. */
export function parseWindowSpec(value: unknown, fallbackTitle: string): WindowSpec {
  if (value !== undefined && !isRecord(value)) throw new GadgetError('The options of a window must be an object');
  const raw = value ?? {};
  return {
    title: parseTitle(raw.title, fallbackTitle),
    width: number(raw.width, 'The width', 160, 1600, 360),
    height: number(raw.height, 'The height', 96, 1200, 240),
    content: raw.content === undefined ? [] : parseContent(raw.content),
  };
}
