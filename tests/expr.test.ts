import { describe, expect, it } from 'vitest';
import { compareValues, evaluate, ExprError, like, parseBlock, parseExpression } from '../src/shell/expr';
import type { Value } from '../src/shell/value';

const ev = (source: string, item: Value = null) => evaluate(source, item, { now: () => 1000 });
const error = (source: string, item: Value = null) => {
  try {
    ev(source, item);
  } catch (e) {
    expect(e).toBeInstanceOf(ExprError);
    return (e as Error).message;
  }
  throw new Error(`${source} did not fail`);
};

describe('parsing', () => {
  it('reads literals, operators by precedence, and the ternary', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('(1 + 2) * 3')).toBe(9);
    expect(ev('2 ** 3 ** 2')).toBe(512);
    expect(ev('10 - 4 - 3')).toBe(3);
    expect(ev('1 < 2 && 3 > 4 || 5 >= 5')).toBe(true);
    expect(ev('true ? "yes" : "no"')).toBe('yes');
    expect(ev('0x10 + .5 + 1e2')).toBe(116.5);
    expect(ev("'a\\'b\\n' + \"c\\u{41}\"")).toBe("a'b\ncA");
    expect(ev('[1, [2], {a: 1, "b c": 2, 3: 4},]')).toEqual([1, [2], { a: 1, 'b c': 2, '3': 4 }]);
    expect(ev('`${1 + 1} and ${"x"}`')).toBe('2 and x');
    expect(ev('1 /* note */ + // to the end\n 1')).toBe(2);
  });

  it('says where it went wrong', () => {
    expect(() => parseExpression('1 +')).toThrow('Unexpected end');
    expect(() => parseExpression('(1')).toThrow('Missing ")"');
    expect(() => parseExpression('1 2')).toThrow('Unexpected "2" (character 3)');
    expect(() => parseExpression('"open')).toThrow('Text without its end');
    expect(() => parseExpression('x => { return 1 }')).toThrow(/expression, not a block/);
  });

  it('takes the braces off a block', () => {
    expect(parseBlock('{ 1 }')).toEqual({ k: 'lit', value: 1 });
    expect(() => parseBlock('{ 1')).toThrow('Missing "}"');
    expect(() => parseBlock('{ }')).toThrow('The block is empty');
  });
});

describe('names', () => {
  const file = { name: 'Notes.txt', size: 120, tags: ['a', 'b'], owner: { name: 'me' } };

  it('finds $_, then fields of the item, then globals', () => {
    expect(ev('$_.size', file)).toBe(120);
    expect(ev('size', file)).toBe(120);
    expect(ev('owner.name', file)).toBe('me');
    expect(ev('tags[1]', file)).toBe('b');
    expect(ev('$_', 'line')).toBe('line');
    expect(ev('like(name, "*.TXT")', file)).toBe(true);
    expect(ev('now()')).toBe(1000);
  });

  it('gives null for what is missing, also deep down', () => {
    expect(ev('nothing', file)).toBe(null);
    expect(ev('nothing.deeper[3]', file)).toBe(null);
    expect(ev('owner?.name', file)).toBe('me');
    expect(ev('size ?? 0')).toBe(0);
  });

  it('never reaches a prototype', () => {
    expect(ev('$_.__proto__', file)).toBe(null);
    expect(ev('$_.constructor', file)).toBe(null);
    expect(ev('name.constructor', file)).toBe(null);
    expect(ev('({}).toString')).toBe(null);
    expect(ev('({ "__proto__": 1 })')).toEqual(JSON.parse('{"__proto__":1}'));
    expect(Object.getPrototypeOf(ev('({ "__proto__": { a: 1 } })'))).toBe(Object.prototype);
    expect(error('name.constructor("x")', file)).toBe('name.constructor is not a function');
    expect(ev('name.__proto__', file)).toBe(null);
    expect(ev('tags.constructor', file)).toBe(null);
    expect(ev('tags.__proto__', file)).toBe(null);
    expect(ev('(1).constructor')).toBe(null);
    expect(ev('Math.constructor')).toBe(null);
  });
});

describe('operators', () => {
  it('compares by content and strictly', () => {
    expect(ev('[1, {a: 2}] == [1, {a: 2}]')).toBe(true);
    expect(ev('1 == "1"')).toBe(false);
    expect(ev('null != 0')).toBe(true);
    expect(ev('"b" > "a"')).toBe(true);
    expect(ev('null > 1')).toBe(false);
    expect(ev('"10" < 9')).toBe(false);
  });

  it('needs numbers for arithmetic and joins text with +', () => {
    expect(ev('"a" + 1 + [2]')).toBe('a1[2]');
    expect(error('null - 1')).toBe('- needs a number, not null');
    expect(error('[1] + 1')).toMatch(/^\+ needs numbers or text/);
    expect(ev('1 / 0')).toBe(null);
    expect(ev('+"12"')).toBe(12);
    expect(ev('typeof 1 + typeof "" + typeof null + typeof like')).toBe('numberstringobjectfunction');
    expect(ev('!0 && !""')).toBe(true);
  });
});

describe('methods and globals', () => {
  it('has the common text, array and number methods', () => {
    expect(ev('"Hello".toUpperCase().slice(1, 3)')).toBe('EL');
    expect(ev('"a,b".split(",").join("-")')).toBe('a-b');
    expect(ev('"aXbX".replaceAll("X", "$&")')).toBe('a$&b$&');
    expect(ev('[3, 1, 2].map(n => n * 2).filter(n => n > 2)')).toEqual([6, 4]);
    expect(ev('[1, 2].map((n, i) => n + i)')).toEqual([1, 3]);
    expect(ev('[{a: 1}].includes({a: 1})')).toBe(true);
    expect(ev('(2.345).toFixed(1)')).toBe('2.3');
    expect(ev('Math.max(1, 5, 3) + Math.floor(2.7)')).toBe(7);
    expect(ev('Object.keys({a: 1, b: 2})')).toEqual(['a', 'b']);
    expect(ev('JSON.parse(JSON.stringify({a: [1]}))')).toEqual({ a: [1] });
    expect(ev('date(0)')).toMatch(/^01-Jan-70/);
  });

  it('refuses what is not there or is not a value', () => {
    expect(error('"x".repeat(3)')).toBe('"x".repeat is not a function');
    expect(error('like')).toBe('function like is not a value');
    expect(error('[like]')).toBe('function like is not a value');
    expect(error('Math')).toBe('Math is not a value');
  });

  it('stops an expression that takes too long', () => {
    const big = Array.from({ length: 1000 }, (_, i) => i);
    expect(error('$_.map(a => $_.map(b => $_.map(c => 1)))', big)).toBe('The expression takes too long');
  });
});

describe('helpers', () => {
  it('matches like AmigaDOS, case aside', () => {
    expect(like('Notes.txt', '*.TXT')).toBe(true);
    expect(like('a.b', 'a?b')).toBe(true);
    expect(like('a+b', 'a+b')).toBe(true);
    expect(like('ab', 'a')).toBe(false);
  });

  it('orders null, booleans, numbers, text, arrays, records', () => {
    const values: Value[] = [{ a: 1 }, 'b', 2, [1], 'A', null, true, 10, false];
    expect(values.sort(compareValues)).toEqual([null, false, true, 2, 10, 'A', 'b', [1], { a: 1 }]);
  });
});
