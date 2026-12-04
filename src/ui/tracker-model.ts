/**
 * The DOM-free half of the tracker gadget: how a row of a pattern, which a program hands
 * over as one text, is cut into cells and coloured pieces.
 */

export type SegmentKind = 'note' | 'effect' | 'plain';

/** A run of characters of one cell that look alike. */
export interface Segment {
  text: string;
  kind: SegmentKind;
  /** Whether the cursor is on these characters. */
  cursor: boolean;
}

/**
 * Cuts a row into its cells at each "|", and every cell into pieces: its first word is the
 * note, its last, if there is more than one, the effect, as a tracker writes them
 * ("C-3 1 C40"). `from` and `to` are the characters of the row the cursor is on. The pieces
 * of a cell join to its text again.
 */
export function trackerCells(row: string, cursor?: { from: number; to: number }): Segment[][] {
  const cells: Segment[][] = [];
  let offset = 0;
  for (const cell of row.split('|')) {
    const words = [...cell.matchAll(/\S+/g)];
    const kinds: SegmentKind[] = new Array(cell.length).fill('plain');
    words.forEach((word, index) => {
      const kind = index === 0 ? 'note' : index === words.length - 1 ? 'effect' : 'plain';
      kinds.fill(kind, word.index, word.index + word[0].length);
    });
    const segments: Segment[] = [];
    for (let i = 0; i < cell.length; i++) {
      const on = cursor !== undefined && offset + i >= cursor.from && offset + i < cursor.to;
      const last = segments[segments.length - 1];
      if (last && last.kind === kinds[i] && last.cursor === on) last.text += cell[i];
      else segments.push({ text: cell[i]!, kind: kinds[i]!, cursor: on });
    }
    cells.push(segments);
    offset += cell.length + 1;
  }
  return cells;
}

/** The number a row is shown with: two hex digits, as trackers count. */
export const rowNumber = (row: number): string => row.toString(16).toUpperCase().padStart(2, '0');

/** Shares the level bars out over the four boxes, in order. */
export function scopeBoxes(levels: number[]): number[][] {
  const each = Math.ceil(levels.length / 4);
  return [0, 1, 2, 3].map((box) => levels.slice(box * each, (box + 1) * each));
}
