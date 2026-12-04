import { describe, expect, it } from 'vitest';
import { MemoryBackend } from '../src/storage/backend';
import { windowKey, WindowMemory } from '../src/ui/window-memory';

const rect = (x: number) => ({ x, y: 10, width: 300, height: 200 });

describe('windowKey', () => {
  it('knows a Shell by its number and drawers and files by their path, whatever the case', () => {
    expect(windowKey({ kind: 'shell', process: 3, path: 'Work:' })).toBe('shell:3');
    expect(windowKey({ kind: 'drawer', path: 'Work:Projects' })).toBe('drawer:work:projects');
    expect(windowKey({ kind: 'editor', path: 'Work:Projects' })).toBe('editor:work:projects');
    expect(windowKey({ kind: 'hex', path: 'Work:Projects/Hello.wasm' })).toBe('hex:work:projects/hello.wasm');
    expect(windowKey({ kind: 'trash' })).toBe('trash');
    expect(windowKey({ kind: 'about' })).toBe('about');
  });
});

describe('WindowMemory', () => {
  it('remembers nothing at first', () => {
    const memory = new WindowMemory(new MemoryBackend());
    expect(memory.session()).toBeNull();
    expect(memory.rect('shell:1')).toBeUndefined();
  });

  it('keeps the open windows in order and each one\'s place, across instances', () => {
    const backend = new MemoryBackend();
    new WindowMemory(backend).save([
      { window: { kind: 'drawer', path: 'Work:' }, rect: rect(1) },
      { window: { kind: 'shell', process: 2, path: 'Work:Projects', zoomed: true }, rect: rect(2) },
    ]);
    const memory = new WindowMemory(backend);
    expect(memory.session()).toEqual([
      { kind: 'drawer', path: 'Work:' },
      { kind: 'shell', process: 2, path: 'Work:Projects', zoomed: true },
    ]);
    expect(memory.rect('drawer:work:')).toEqual(rect(1));
    expect(memory.rect('shell:2')).toEqual(rect(2));
  });

  it('still knows the place of a window that was closed', () => {
    const memory = new WindowMemory(new MemoryBackend());
    memory.save([{ window: { kind: 'about' }, rect: rect(5) }]);
    memory.save([]);
    expect(memory.session()).toEqual([]);
    expect(memory.rect('about')).toEqual(rect(5));
  });

  it('forgets the oldest places beyond its limit', () => {
    const memory = new WindowMemory(new MemoryBackend());
    for (let i = 0; i < 205; i++) memory.save([{ window: { kind: 'drawer', path: `Work:d${i}` }, rect: rect(i) }]);
    expect(memory.rect('drawer:work:d0')).toBeUndefined();
    expect(memory.rect('drawer:work:d4')).toBeUndefined();
    expect(memory.rect('drawer:work:d5')).toEqual(rect(5));
    expect(memory.rect('drawer:work:d204')).toEqual(rect(204));
  });

  it('treats unreadable or foreign data as nothing remembered', () => {
    const backend = new MemoryBackend();
    for (const junk of ['not json', '[]', '{"version":2,"rects":{},"open":[]}', '{"version":1,"rects":7}']) {
      backend.set('bos:ui:windows', junk);
      expect(new WindowMemory(backend).session()).toBeNull();
    }
    backend.set(
      'bos:ui:windows',
      JSON.stringify({ version: 1, rects: { a: { x: 1 }, b: rect(2) }, open: [{ kind: 'nonsense' }, { kind: 'about' }, 5] }),
    );
    const memory = new WindowMemory(backend);
    expect(memory.rect('a')).toBeUndefined();
    expect(memory.rect('b')).toEqual(rect(2));
    expect(memory.session()).toEqual([{ kind: 'about' }]);
  });
});
