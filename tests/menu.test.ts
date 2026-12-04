import { describe, expect, it } from 'vitest';
import { findShortcut, type Menu } from '../src/ui/menu';

const noop = () => {};
let closeEnabled = true;
const menus: Menu[] = [
  { title: 'Workbench', items: [{ label: 'New Shell', shortcut: 'S', run: noop }, { label: 'About...', run: noop }] },
  {
    title: 'Window',
    items: [
      { label: 'Zoom', shortcut: 'z', run: noop },
      'separator',
      { label: 'Close', shortcut: 'K', enabled: () => closeEnabled, run: noop },
    ],
  },
];

const press = (code: string, modifiers: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean }> = { altKey: true }) =>
  findShortcut(menus, { altKey: false, ctrlKey: false, metaKey: false, code, ...modifiers })?.label;

describe('findShortcut', () => {
  it('finds an item by Alt plus its letter, in any menu and any case', () => {
    expect(press('KeyS')).toBe('New Shell');
    expect(press('KeyZ')).toBe('Zoom');
    expect(press('KeyK')).toBe('Close');
  });

  it('ignores keys without Alt, unknown letters and items without a shortcut', () => {
    expect(press('KeyS', {})).toBeUndefined();
    expect(press('KeyQ')).toBeUndefined();
    expect(press('KeyA')).toBeUndefined();
  });

  it('leaves AltGr (Ctrl+Alt) and Cmd combinations alone, so symbols can be typed', () => {
    expect(press('KeyS', { altKey: true, ctrlKey: true })).toBeUndefined();
    expect(press('KeyS', { altKey: true, metaKey: true })).toBeUndefined();
  });

  it('skips a disabled item', () => {
    closeEnabled = false;
    expect(press('KeyK')).toBeUndefined();
    closeEnabled = true;
    expect(press('KeyK')).toBe('Close');
  });
});
