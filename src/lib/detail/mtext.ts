// Detail Library — text helpers shared by the layout model and the DXF writer:
// width estimates (so labels can be placed without a font engine), word wrap,
// and MTEXT escaping (so user/AI text can never break the DXF structure).

export type FontName = 'Arial' | 'Calibri';

/** MTEXT line pitch at line-spacing factor 1.0: 5/3 of the text height. */
export const LINE_PITCH = 5 / 3;

// Arial advance widths in 1/1000 em (regular). Anything missing uses 556.
const ARIAL: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191, '(': 333, ')': 333, '*': 389, '+': 584,
  ',': 278, '-': 333, '.': 278, '/': 278, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500, K: 667, L: 556, M: 833, N: 722,
  O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333, '{': 334, '|': 260, '}': 334, '~': 584,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556,
  o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
};

// AutoCAD sizes a TrueType font so the text height is about the cap height;
// the em is then ~1.36 x the height (measured on the team template: a 2.0-high
// "ADJACENT WALL" multileader is 23.0 wide). Rounded up a little for safety.
const EM_PER_HEIGHT = 1.4;
const CALIBRI_FACTOR = 0.9;

/** Estimated width of one line of plain text, in drawing units. */
export function textWidth(line: string, height: number, font: FontName = 'Arial'): number {
  let units = 0;
  for (const ch of line) units += ARIAL[ch] ?? 556;
  const w = (units / 1000) * EM_PER_HEIGHT * height;
  return font === 'Calibri' ? w * CALIBRI_FACTOR : w;
}

/** Height of an n-line MTEXT block (cap height of line 1 to descender of line n). */
export function blockHeight(lines: number, height: number): number {
  return height + Math.max(0, lines - 1) * LINE_PITCH * height + 0.3 * height;
}

/**
 * Greedy word wrap to a maximum width. Words longer than a line are broken.
 * Always returns at least one line.
 */
export function wrapText(text: string, height: number, maxWidth: number, font: FontName = 'Arial'): string[] {
  const words = plainLine(text).split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (let word of words) {
    while (textWidth(word, height, font) > maxWidth && word.length > 1) {
      // Break an over-long word.
      let n = word.length - 1;
      while (n > 1 && textWidth(word.slice(0, n), height, font) > maxWidth) n--;
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    const next = cur ? `${cur} ${word}` : word;
    if (cur && textWidth(next, height, font) > maxWidth) {
      lines.push(cur);
      cur = word;
    } else {
      cur = next;
    }
  }
  if (cur || lines.length === 0) lines.push(cur);
  return lines;
}

/**
 * One plain line: control characters (incl. CR/LF/TAB), C1 controls and the
 * Unicode line/paragraph separators become spaces; runs of spaces collapse.
 */
export function plainLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

/**
 * Escape one plain line for MTEXT content. After this, the text cannot start
 * a format code, a group, a new DXF tag or an AutoCAD %% control code:
 *   \ → \\   { → \{   } → \}   %% → %\U+0025   ^ → ^ (caret space, the DXF
 *   escape for a literal caret), and every control character is gone.
 */
export function escapeMTextLine(s: string): string {
  return plainLine(s)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\^/g, '^ ')
    .replace(/%%/g, '%\\U+0025');
}

/** Escape and join lines with the MTEXT paragraph break \P. */
export function mtextContent(lines: readonly string[]): string {
  return lines.map(escapeMTextLine).join('\\P');
}

/** DXF tag values are limited to 255 characters; MTEXT text goes in 250-char chunks. */
export const MTEXT_CHUNK = 250;

/**
 * Split MTEXT content into chunks of at most MTEXT_CHUNK characters for group
 * codes 3 (all but the last) and 1 (the last). Never splits a surrogate pair,
 * and moves a boundary off a space so no chunk starts or ends with whitespace
 * (readers may trim tag values).
 */
export function chunkMText(content: string): string[] {
  const chars = Array.from(content); // code points
  const units = (from: number, to: number) => chars.slice(from, to).join('').length; // UTF-16 length
  const out: string[] = [];
  let i = 0;
  while (units(i, chars.length) > MTEXT_CHUNK) {
    let end = i + 1;
    while (end < chars.length && units(i, end + 1) <= MTEXT_CHUNK) end++;
    // Move the boundary off a space (readers may trim tag values).
    let back = 0;
    while (back < 20 && end - 1 > i && (chars[end - 1] === ' ' || chars[end] === ' ')) {
      end--;
      back++;
    }
    out.push(chars.slice(i, end).join(''));
    i = end;
  }
  out.push(chars.slice(i).join(''));
  return out;
}
