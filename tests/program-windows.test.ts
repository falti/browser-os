import { describe, expect, it } from 'vitest';
import { FileSystem, Volume } from '../src/fs';
import {
  createSyscalls,
  GadgetError,
  MAX_GADGETS,
  parseContent,
  parseWindowSpec,
  SyscallError,
  type Gadget,
  type WindowEvent,
  type WindowSpec,
} from '../src/process';
import { MemoryBackend } from '../src/storage/backend';
import { MAX_PROGRAM_WINDOWS, ProgramWindows } from '../src/ui/program-windows';

describe('parseContent', () => {
  it('takes the kinds of gadget, a bare string as text, and fills in what is left out', () => {
    expect(
      parseContent([
        'Hello',
        { type: 'text', text: 'World' },
        { type: 'input', id: 'name', label: 'Name', value: 'x' },
        { type: 'input', id: 'other' },
        { type: 'textarea', id: 'notes', rows: 999 },
        { type: 'checkbox', id: 'loud', label: 'Loud', checked: true },
        { type: 'row', children: [{ type: 'button', id: 'ok', label: 'Ok' }, 'beside'] },
      ]),
    ).toEqual([
      { type: 'text', text: 'Hello' },
      { type: 'text', text: 'World' },
      { type: 'input', id: 'name', label: 'Name', value: 'x' },
      { type: 'input', id: 'other', label: '' },
      { type: 'textarea', id: 'notes', label: '', rows: 40 },
      { type: 'checkbox', id: 'loud', label: 'Loud', checked: true },
      { type: 'row', children: [{ type: 'button', id: 'ok', label: 'Ok' }, { type: 'text', text: 'beside' }] },
    ]);
  });

  it('hands on nothing but what a gadget is made of', () => {
    const [button] = parseContent([{ type: 'button', id: 'b', label: 'B', onclick: 'evil()', innerHTML: '<img>', __proto__: { x: 1 } }]);
    expect(Object.keys(button!).sort()).toEqual(['id', 'label', 'type']);
  });

  it('refuses what is not a description of gadgets', () => {
    const bad: unknown[] = [
      'text',
      { type: 'button' },
      [42],
      [null],
      [{ type: 'script', text: 'x' }],
      [{ type: 'html', html: '<b>' }],
      [{ type: 'text', text: 42 }],
      [{ type: 'button', id: '', label: 'x' }],
      [{ type: 'button', id: 'a' }],
      [{ type: 'button', id: 'a', label: 'x' }, { type: 'input', id: 'a' }],
      [{ type: 'checkbox', id: 'a', label: 'x', checked: 'yes' }],
      [{ type: 'row', children: [{ type: 'row', children: [] }] }],
      [{ type: 'row', children: 'x' }],
      [{ type: 'text', text: 'x'.repeat(10_001) }],
      Array.from({ length: MAX_GADGETS + 1 }, () => 'x'),
      [{ type: 'row', children: Array.from({ length: MAX_GADGETS }, () => 'x') }],
    ];
    for (const content of bad) expect(() => parseContent(content), JSON.stringify(content).slice(0, 60)).toThrow(GadgetError);
  });
});

describe('parseWindowSpec', () => {
  it('has defaults and keeps sizes within reason', () => {
    expect(parseWindowSpec(undefined, 'Hello.js')).toEqual({ title: 'Hello.js', width: 360, height: 240, content: [] });
    expect(parseWindowSpec({ title: 'T', width: 1e9, height: -5, content: ['x'] }, 'p')).toEqual({
      title: 'T',
      width: 1600,
      height: 96,
      content: [{ type: 'text', text: 'x' }],
    });
  });

  it('refuses other things', () => {
    for (const bad of ['x', [], { title: 42 }, { width: '100' }, { width: NaN }, { title: 'x'.repeat(81) }]) {
      expect(() => parseWindowSpec(bad, 'p'), JSON.stringify(bad)).toThrow(GadgetError);
    }
  });
});

/** Stands in for the screen: records what the windows are told. */
function fakeScreen() {
  const surfaces: { spec: WindowSpec; content: Gadget[]; title: string; open: boolean; emit(e: WindowEvent): void; userCloses(): void }[] = [];
  const windows = new ProgramWindows((spec, onEvent, onClosed) => {
    const surface = {
      spec,
      content: spec.content,
      title: spec.title,
      open: true,
      emit: onEvent,
      userCloses: () => {
        surface.open = false;
        onClosed();
      },
    };
    surfaces.push(surface);
    return {
      setContent: (content) => (surface.content = content),
      setTitle: (title) => (surface.title = title),
      close: () => surface.userCloses(),
    };
  });
  return { windows, surfaces };
}

const spec = (title = 'W'): WindowSpec => ({ title, width: 300, height: 200, content: [] });
const click = (id: string): WindowEvent => ({ type: 'click', id, values: {} });

describe('ProgramWindows', () => {
  it('hands events to the program in order, whether it waits already or asks later', async () => {
    const { windows, surfaces } = fakeScreen();
    const id = windows.open(spec());
    surfaces[0]!.emit(click('a'));
    surfaces[0]!.emit(click('b'));
    expect(await windows.nextEvent(id)).toEqual(click('a'));
    expect(await windows.nextEvent(id)).toEqual(click('b'));
    const waiting = windows.nextEvent(id);
    surfaces[0]!.emit(click('c'));
    expect(await waiting).toEqual(click('c'));
  });

  it('tells a waiting program that the user closed the window, and forgets the window', async () => {
    const { windows, surfaces } = fakeScreen();
    const id = windows.open(spec());
    const waiting = windows.nextEvent(id);
    surfaces[0]!.userCloses();
    expect(await waiting).toEqual({ type: 'close' });
    expect(await windows.nextEvent(id)).toEqual({ type: 'close' });
    expect(windows.setContent(id, [])).toBe(false);
    expect(windows.setTitle(id, 'x')).toBe(false);
    expect(windows.count).toBe(0);
    surfaces[0]!.emit(click('late')); // must not throw or come back
    expect(await windows.nextEvent(id)).toEqual({ type: 'close' });
  });

  it('changes content and title, closes on request, and keeps windows apart', async () => {
    const { windows, surfaces } = fakeScreen();
    const a = windows.open(spec('A'));
    const b = windows.open(spec('B'));
    expect(windows.setContent(b, [{ type: 'text', text: 'new' }])).toBe(true);
    expect(windows.setTitle(b, 'B2')).toBe(true);
    expect(surfaces.map((s) => s.title)).toEqual(['A', 'B2']);
    expect(surfaces[1]!.content).toEqual([{ type: 'text', text: 'new' }]);
    windows.close(a);
    windows.close(a);
    windows.close(99);
    expect(surfaces.map((s) => s.open)).toEqual([false, true]);
    surfaces[1]!.emit(click('x'));
    expect(await windows.nextEvent(b)).toEqual(click('x'));
  });

  it('limits the windows of a program, the waits and the waiting events', async () => {
    const { windows, surfaces } = fakeScreen();
    const ids = Array.from({ length: MAX_PROGRAM_WINDOWS }, () => windows.open(spec()));
    expect(() => windows.open(spec())).toThrow(SyscallError);
    windows.close(ids[0]!);
    const again = windows.open(spec());
    expect(ids).not.toContain(again);

    void windows.nextEvent(again);
    expect(() => windows.nextEvent(again)).toThrow(SyscallError);

    for (let i = 0; i < 1000; i++) surfaces[1]!.emit(click(String(i)));
    let got = 0;
    while (got < 1000) {
      const event = await Promise.race([windows.nextEvent(ids[1]!), Promise.resolve(null)]);
      if (!event) break;
      got++;
    }
    expect(got).toBe(64);
  });

  it('closes everything when the program ends', () => {
    const { windows, surfaces } = fakeScreen();
    windows.open(spec());
    windows.open(spec());
    windows.closeAll();
    expect(surfaces.map((s) => s.open)).toEqual([false, false]);
    expect(windows.count).toBe(0);
  });
});

describe('window system calls', () => {
  const fs = new FileSystem([new Volume('RAM', new MemoryBackend(), { capacity: 1024 })]);
  const env = { fs, cwd: 'RAM:', print: () => {}, input: async () => '', system: () => ({ output: '', ok: true }) };

  it('check what the program sends before the window system sees it', () => {
    const { windows, surfaces } = fakeScreen();
    const call = createSyscalls({ ...env, windows, name: 'Hello.js' });
    const id = call('win.open', [{ content: ['hi'] }]) as number;
    expect(surfaces[0]!.spec).toEqual({ title: 'Hello.js', width: 360, height: 240, content: [{ type: 'text', text: 'hi' }] });
    call('win.set', [id, [{ type: 'button', id: 'go', label: 'Go', evil: true }]]);
    expect(surfaces[0]!.content).toEqual([{ type: 'button', id: 'go', label: 'Go' }]);
    call('win.title', [id, 'New']);
    expect(surfaces[0]!.title).toBe('New');

    expect(() => call('win.set', [id, [{ type: 'iframe' }]])).toThrow(GadgetError);
    expect(() => call('win.set', ['1', []])).toThrow(SyscallError);
    expect(() => call('win.title', [id, 42])).toThrow(GadgetError);
    expect(() => call('win.open', ['x'])).toThrow(GadgetError);
    expect(surfaces[0]!.content).toEqual([{ type: 'button', id: 'go', label: 'Go' }]);

    call('win.close', [id]);
    expect(() => call('win.set', [id, []])).toThrow('The window is closed');
  });

  it('fail politely without a window system', () => {
    const call = createSyscalls(env);
    expect(() => call('win.open', [{}])).toThrow('No window system');
  });
});
