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
  | { type: 'row'; children: Gadget[] };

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
