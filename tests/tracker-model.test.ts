import { describe, expect, it } from 'vitest';
import { GadgetError, parseContent, type TrackerGadget } from '../src/process';
import { rowNumber, scopeBoxes, trackerCells } from '../src/ui/tracker-model';

describe('trackerCells', () => {
  it('cuts a row into cells, and a cell into note, sample and effect', () => {
    const cells = trackerCells('C-3 1 C40|--- 0 000');
    expect(cells).toEqual([
      [
        { text: 'C-3', kind: 'note', cursor: false },
        { text: ' 1 ', kind: 'plain', cursor: false },
        { text: 'C40', kind: 'effect', cursor: false },
      ],
      [
        { text: '---', kind: 'note', cursor: false },
        { text: ' 0 ', kind: 'plain', cursor: false },
        { text: '000', kind: 'effect', cursor: false },
      ],
    ]);
  });

  it('marks the characters the cursor is on, counted along the whole row', () => {
    const [, second] = trackerCells('C-3 1 C40|--- 0 000', { from: 17, to: 18 });
    expect(second!.filter((s) => s.cursor)).toEqual([{ text: '0', kind: 'effect', cursor: true }]);
    expect(second!.map((s) => s.text)).toEqual(['---', ' 0 ', '0', '0', '0']);
    const [first] = trackerCells('C-3 1 C40|--- 0 000', { from: 0, to: 3 });
    expect(first![0]).toEqual({ text: 'C-3', kind: 'note', cursor: true });
  });

  it('gives back every character of any text', () => {
    for (const row of ['', '|', 'one', '  a  b  ', 'a|b c|d e f|', '||x']) {
      const cells = trackerCells(row, { from: 1, to: 4 });
      expect(cells.map((cell) => cell.map((s) => s.text).join('')).join('|')).toBe(row);
    }
  });
});

describe('the figures of a tracker', () => {
  it('numbers rows in hex', () => {
    expect([0, 9, 10, 63, 255].map(rowNumber)).toEqual(['00', '09', '0A', '3F', 'FF']);
  });

  it('shares the level bars out over four boxes', () => {
    expect(scopeBoxes([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([[1, 2], [3, 4], [5, 6], [7, 8]]);
    expect(scopeBoxes([1, 2, 3, 4])).toEqual([[1], [2], [3], [4]]);
    expect(scopeBoxes([])).toEqual([[], [], [], []]);
  });
});

describe('a tracker gadget', () => {
  it('is handed on with its known fields only, and what is left out filled in', () => {
    const [made] = parseContent([
      {
        type: 'tracker',
        id: 't',
        lcd: [{ label: 'POS', value: '00', style: 'color:red' }],
        controls: [{ id: 'p', label: 'PLAY', pressed: true, onclick: 'evil()' }],
        rows: ['C-3 1 C40', ''],
        first: -1,
        current: 1,
        cursor: { row: 1, from: 4, to: 5, html: '<b>' },
        scope: [0, 50, 250],
        innerHTML: '<img>',
      },
    ]);
    expect(made).toEqual({
      type: 'tracker',
      id: 't',
      lcd: [{ label: 'POS', value: '00' }],
      controls: [{ id: 'p', label: 'PLAY', pressed: true }],
      menu: [],
      status: [],
      rows: ['C-3 1 C40', ''],
      first: -1,
      current: 1,
      cursor: { row: 1, from: 4, to: 5 },
      scope: [0, 50, 100],
    } satisfies TrackerGadget);
    expect(parseContent([{ type: 'tracker', id: 't' }])[0]).toMatchObject({ rows: [], current: -1, first: 0, scope: [] });
  });

  it('is refused when it is not what a tracker is made of', () => {
    const bad: unknown[] = [
      { type: 'tracker' },
      { type: 'tracker', id: 't', rows: 'C-3' },
      { type: 'tracker', id: 't', rows: [1] },
      { type: 'tracker', id: 't', rows: new Array(65).fill('') },
      { type: 'tracker', id: 't', rows: ['x'.repeat(121)] },
      { type: 'tracker', id: 't', controls: [{ id: 't', label: 'same id' }] },
      { type: 'tracker', id: 't', controls: [{ id: 'a', label: 'A', pressed: 'yes' }] },
      { type: 'tracker', id: 't', menu: new Array(17).fill(0).map((_, i) => ({ id: `m${i}`, label: 'M' })) },
      { type: 'tracker', id: 't', lcd: ['POS 00'] },
      { type: 'tracker', id: 't', current: 1.5 },
      { type: 'tracker', id: 't', cursor: 3 },
      { type: 'tracker', id: 't', scope: ['high'] },
      { type: 'row', children: [{ type: 'tracker', id: 't' }] },
    ];
    for (const gadget of bad) expect(() => parseContent([gadget]), JSON.stringify(gadget).slice(0, 60)).toThrow(GadgetError);
  });
});
