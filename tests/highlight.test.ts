import { describe, expect, it } from 'vitest';
import greet from '../userland/programs/Greet.wat?raw';
import hello from '../userland/programs/Hello.ts?raw';
import { highlight, languageOf, type Language } from '../src/ui/highlight';

/** The coloured spans only, as "kind:text". */
const coloured = (text: string, language: Language) =>
  highlight(text, language)
    .filter((span) => span.kind !== null)
    .map((span) => `${span.kind}:${span.text}`);

const whole = (text: string, language: Language) =>
  highlight(text, language)
    .map((span) => span.text)
    .join('');

describe('the language of a file', () => {
  it('goes by the ending of its name', () => {
    expect(languageOf('Work:Projects/Hello.js')).toBe('js');
    expect(languageOf('Work:Projects/HELLO.TS')).toBe('ts');
    expect(languageOf('RAM:Greet.wat')).toBe('wat');
    expect(languageOf('Work:ReadMe')).toBeNull();
    expect(languageOf('Work:Notes.txt')).toBeNull();
    expect(languageOf('Work:js')).toBeNull();
    expect(languageOf('Work:a.js/Notes')).toBeNull();
  });
});

describe('colouring JavaScript', () => {
  it('knows comments, strings, numbers and keywords', () => {
    expect(coloured("const n = 0x1F + 2.5e3; // sum\nprint('it''s', `a\nb`) /* x */", 'js')).toEqual([
      'keyword:const',
      'number:0x1F',
      'number:2.5e3',
      'comment:// sum',
      "string:'it''s'",
      'string:`a\nb`',
      'comment:/* x */',
    ]);
  });

  it('ends a string in quotes with its line, and minds escapes', () => {
    expect(coloured("a = 'open\nlet b = 'it\\'s'", 'js')).toEqual(["string:'open", 'keyword:let', "string:'it\\'s'"]);
  });

  it('leaves the names of properties and plain uses of sometime keywords alone', () => {
    expect(coloured('entry.type === from; x.new; for (const a of list) {}', 'js')).toEqual(['keyword:for', 'keyword:const', 'keyword:of']);
    expect(coloured("import x from './y'; export async function f() {}", 'js')).toEqual([
      'keyword:import',
      'keyword:from',
      "string:'./y'",
      'keyword:export',
      'keyword:async',
      'keyword:function',
    ]);
  });

  it('tells a regular expression from a division', () => {
    expect(coloured('const r = /["\'/]+[/]/g; a = b / c / d; return /x/.test(s)', 'js')).toEqual([
      'keyword:const',
      'string:/["\'/]+[/]/g',
      'keyword:return',
      'string:/x/',
    ]);
  });

  it('has no types', () => {
    expect(coloured('let string: number', 'js')).toEqual(['keyword:let']);
  });
});

describe('colouring TypeScript', () => {
  it('knows its keywords and types, and those of AssemblyScript', () => {
    expect(coloured('interface A { readonly n: i32; type: string }\ntype B = keyof A;', 'ts')).toEqual([
      'keyword:interface',
      'keyword:readonly',
      'type:i32',
      'type:string',
      'keyword:type',
      'keyword:keyof',
    ]);
  });

  it('gives a seeded source back whole', () => {
    expect(whole(hello, 'ts')).toBe(hello);
    expect(coloured(hello, 'ts')).toContain('keyword:function');
    expect(coloured(hello, 'ts')).toContain('string:"Hello, "');
  });
});

describe('colouring WebAssembly text', () => {
  it('knows structure, instructions, types, names, numbers, strings and comments', () => {
    expect(coloured('(func $add (param $a i32) (result i32) ;; adds\n  local.get $a i32.const -0x10 i32.add)', 'wat')).toEqual([
      'keyword:func',
      'name:$add',
      'keyword:param',
      'name:$a',
      'type:i32',
      'keyword:result',
      'type:i32',
      'comment:;; adds',
      'instruction:local.get',
      'name:$a',
      'instruction:i32.const',
      'number:-0x10',
      'instruction:i32.add',
    ]);
    expect(coloured('(data (i32.const 8) "a\\"b;;") (; one (; two ;) still ;) (memory 1)', 'wat')).toEqual([
      'keyword:data',
      'instruction:i32.const',
      'number:8',
      'string:"a\\"b;;"',
      'comment:(; one (; two ;) still ;)',
      'keyword:memory',
      'number:1',
    ]);
    expect(coloured('i32.load offset=8 align=4', 'wat')).toEqual(['instruction:i32.load']);
  });

  it('gives the seeded example back whole', () => {
    expect(whole(greet, 'wat')).toBe(greet);
    expect(coloured(greet, 'wat')).toContain('keyword:module');
  });
});

describe('any text', () => {
  it('comes back whole, also when it is cut off anywhere', () => {
    const texts: [string, Language][] = [
      [hello, 'ts'],
      [hello, 'js'],
      [greet, 'wat'],
      ['a = /unfinished\n"open\n`open ${x', 'js'],
      ['(; never closed "', 'wat'],
    ];
    for (const [text, language] of texts) {
      for (let length = 0; length <= text.length; length += 13) {
        const part = text.slice(0, length);
        expect(whole(part, language)).toBe(part);
      }
    }
  });
});
