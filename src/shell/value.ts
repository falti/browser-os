/**
 * What flows between the commands of a pipeline: JSON values. A text command's output is a
 * stream of strings, one per line; `list`, `ps` and the like give records.
 */
export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };

/** A JSON object, as a command gives one for a file, a process or a log entry. */
export type JsonRecord = { [key: string]: Value };

/**
 * How a stream is shown when it reaches the end of the pipeline: the lines for the window.
 * A command that gives records of a known shape sets one, so that `list` still looks like
 * `list`; a filter that keeps the shape passes it on. Without one, formatValues() decides.
 */
export type View = (values: readonly Value[]) => string[];

export function isRecord(value: Value | undefined): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A field of a value as text, for a view: empty when the value is not a record or lacks it. */
export function field(value: Value, key: string): string {
  if (!isRecord(value)) return '';
  const v = value[key];
  return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** A field of a value as a number, for a view: 0 when it is not one. */
export function numberField(value: Value, key: string): number {
  const v = isRecord(value) ? value[key] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

const MAX_CELL = 40;

/** One value as the text of a table cell or a line. */
export function cellText(value: Value | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.replace(/\n/g, ' ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function cut(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text;
}

/**
 * One record as lines of "key : value", keys padded alike. `formats` words some fields
 * otherwise (a date, for one).
 */
export function formatRecord(record: JsonRecord, formats: Record<string, (value: Value) => string> = {}): string[] {
  const keys = Object.keys(record);
  const width = Math.max(0, ...keys.map((key) => key.length));
  return keys.map((key) => `${key.padEnd(width)} : ${formats[key]?.(record[key]!) ?? cellText(record[key])}`.trimEnd());
}

/**
 * Records as a table: a column for each key that any of them has, in the order first seen,
 * with the names on top. Numbers stand to the right; long cells are cut, except in the last
 * column.
 */
export function formatTable(records: readonly JsonRecord[]): string[] {
  const keys: string[] = [];
  for (const record of records) for (const key of Object.keys(record)) if (!keys.includes(key)) keys.push(key);
  const columns = keys.map((key, i) => {
    const last = i === keys.length - 1;
    const cells = records.map((record) => (last ? cellText(record[key]) : cut(cellText(record[key]), MAX_CELL)));
    const numeric = records.every((record) => record[key] === undefined || record[key] === null || typeof record[key] === 'number');
    const width = Math.max(key.length, ...cells.map((cell) => cell.length));
    return { key, cells, numeric, width, last };
  });
  const line = (cell: (column: (typeof columns)[number]) => string, numeric: (column: (typeof columns)[number]) => boolean) =>
    columns
      .map((column) => {
        const text = cell(column);
        if (column.last && !numeric(column)) return text;
        return numeric(column) ? text.padStart(column.width) : text.padEnd(column.width);
      })
      .join('  ')
      .trimEnd();
  return [
    line((column) => column.key, (column) => column.numeric),
    ...records.map((_, row) => line((column) => column.cells[row]!, (column) => column.numeric)),
  ];
}

/**
 * The lines a stream shows when no view was set: a string as it is, a lone record as
 * "key : value" lines, records that follow one another as one table, anything else as JSON.
 */
export function formatValues(values: readonly Value[]): string[] {
  const lines: string[] = [];
  for (let i = 0; i < values.length; ) {
    const value = values[i]!;
    if (isRecord(value)) {
      let end = i + 1;
      while (end < values.length && isRecord(values[end])) end++;
      const records = values.slice(i, end) as JsonRecord[];
      lines.push(...(records.length === 1 ? formatRecord(records[0]!) : formatTable(records)));
      i = end;
      continue;
    }
    lines.push(typeof value === 'string' ? value : JSON.stringify(value));
    i++;
  }
  return lines;
}

/** A value that came from outside and is not JSON data, or is too much of it. */
export class ValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

/** How deep arrays and records may nest in a value from outside. */
export const MAX_VALUE_DEPTH = 64;

/**
 * Copies a value that came from outside (a program in its sandbox) as JSON data, or throws
 * ValueError: null, true and false, finite numbers, text, arrays and plain records, nothing
 * else, nested at most MAX_VALUE_DEPTH deep. `budget.size` is what may still be spent, about
 * a unit for each character of text or key and a few for each value; it is counted down.
 * The copy shares nothing with the original and has nothing but data in it: records are
 * made with Object.fromEntries, so even a key "__proto__" is only a key.
 */
export function copyValue(value: unknown, budget: { size: number }, depth = 0): Value {
  if ((budget.size -= 4) < 0) throw new ValueError('Too much data');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ValueError('A number must be finite');
    return value;
  }
  if (typeof value === 'string') {
    if ((budget.size -= value.length) < 0) throw new ValueError('Too much data');
    return value;
  }
  if (depth >= MAX_VALUE_DEPTH) throw new ValueError(`Nested more than ${MAX_VALUE_DEPTH} deep`);
  if (Array.isArray(value)) return value.map((item) => copyValue(item, budget, depth + 1));
  // By tag, not prototype: a value from a sandbox was made in another realm.
  if (typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) throw new ValueError('Only plain records are values');
    return Object.fromEntries(
      Object.keys(value).map((key) => {
        if ((budget.size -= key.length) < 0) throw new ValueError('Too much data');
        // Data only: a getter would be code of the program, run here.
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (!field || !('value' in field)) throw new ValueError('Only plain records are values');
        return [key, copyValue(field.value, budget, depth + 1)];
      }),
    ) as JsonRecord;
  }
  throw new ValueError(`Not JSON data: ${Object.prototype.toString.call(value).slice(8, -1)}`);
}
