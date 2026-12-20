import { describe, expect, it } from 'vitest';
import { chunkMText, escapeMTextLine, mtextContent, MTEXT_CHUNK, plainLine, textWidth, wrapText } from './mtext';

describe('MTEXT escaping', () => {
  it('escapes backslash, braces, carets and %% codes', () => {
    expect(escapeMTextLine('a\\b')).toBe('a\\\\b');
    expect(escapeMTextLine('{x}')).toBe('\\{x\\}');
    expect(escapeMTextLine('\\P')).toBe('\\\\P');
    expect(escapeMTextLine('^J')).toBe('^ J');
    expect(escapeMTextLine('90%%d')).toBe('90%\\U+0025d');
    expect(escapeMTextLine('10X10X48 GUTTER BOX')).toBe('10X10X48 GUTTER BOX');
    expect(escapeMTextLine('2" PVC')).toBe('2" PVC');
  });

  it('removes every control character and line separator', () => {
    expect(plainLine('a\r\nb\tc\u0000d\u0085e f g')).toBe('a b c d e f g');
    expect(escapeMTextLine('x\n  0\nLINE')).toBe('x 0 LINE');
  });

  it('joins lines with \\P', () => {
    expect(mtextContent(['a', 'b{'])).toBe('a\\Pb\\{');
  });
});

describe('chunkMText', () => {
  it('splits at 250 characters, never at a space or inside a surrogate pair', () => {
    const s = ('word '.repeat(120) + '😀'.repeat(200)).trim();
    const chunks = chunkMText(s);
    expect(chunks.join('')).toBe(s);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(MTEXT_CHUNK);
      expect(c).not.toMatch(/^\s|\s$/);
      expect(c).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
    expect(chunkMText('short')).toEqual(['short']);
  });
});

describe('text metrics', () => {
  it('estimates widths close to the template (2.0-high "ADJACENT WALL" is ~23 wide)', () => {
    expect(textWidth('ADJACENT WALL', 2)).toBeGreaterThan(22);
    expect(textWidth('ADJACENT WALL', 2)).toBeLessThan(26);
    expect(textWidth('abc', 2, 'Calibri')).toBeLessThan(textWidth('abc', 2, 'Arial'));
  });

  it('wraps to a width and breaks words that are too long', () => {
    const lines = wrapText('one two three four five six seven', 2, 20);
    for (const l of lines) expect(textWidth(l, 2)).toBeLessThanOrEqual(20);
    expect(lines.join(' ')).toBe('one two three four five six seven');
    const long = wrapText('x'.repeat(100), 2, 20);
    expect(long.length).toBeGreaterThan(1);
    expect(wrapText('', 2, 20)).toEqual(['']);
  });
});
