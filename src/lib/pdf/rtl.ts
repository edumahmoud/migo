/**
 * Minimal bidi for pdf-lib.
 *
 * pdf-lib shapes Arabic with fontkit but has no bidi, so a line has to be
 * split into Arabic and Latin runs and drawn run by run, right to left.
 * Extracted from the receipt generator so every PDF in the app (receipts,
 * statements) wraps and orders text the same way.
 */

export const isArabicChar = (c: string) => /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(c);
export const isLatinChar = (c: string) => /[A-Za-z0-9]/.test(c);
export const MIRROR: Record<string, string> = { '(': ')', ')': '(' };

export interface Run {
  text: string;
  arabic: boolean;
  /** Whitespace/punctuation sitting between an Arabic and a Latin run. */
  neutral?: boolean;
}

export function splitRuns(text: string, baseRtl: boolean): Run[] {
  const chars = Array.from(text);
  const cls = chars.map((c, i) => (isArabicChar(c) ? 'A' : isLatinChar(c) || (c === '+' && /[0-9]/.test(chars[i + 1] ?? '')) ? 'L' : 'N'));
  for (let i = 0; i < chars.length; i++) {
    if (cls[i] !== 'N') continue;
    let j = i;
    while (j < chars.length && cls[j] === 'N') j++;
    const prev = i > 0 ? cls[i - 1] : null;
    const next = j < chars.length ? cls[j] : null;
    // Neutrals (spaces, brackets) inside one script keep that script's class. With only
    // one neighbour they follow it — a trailing ")" after Latin text stays Latin, so
    // RTL mirroring no longer turns "Name (CODE)" into "(Name (CODE".
    //
    // Between two different scripts the neutral stretch is its own run: it is the gap
    // between them, so it must belong to neither. Folding it into the left-hand run put
    // the space on the wrong side once the line was reversed, and "دورة ICT — الصف"
    // came out as "دورة — ICTالصف" (the space between the code and the Arabic vanished).
    const fill = prev && next && prev !== next
      ? 'N'
      : (prev && next ? prev : (prev ?? next) ?? (baseRtl ? 'A' : 'L'));
    for (let k = i; k < j; k++) cls[k] = fill;
    i = j - 1;
  }
  // Brackets stick to adjacent Latin text so "(CODE)" keeps its pair inside the Latin
  // run instead of being mirrored apart by RTL shaping ("Name (CODE)" stayed "(Name (CODE").
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '(') { let j = i + 1; while (j < chars.length && chars[j] === ' ') j++; if (j < chars.length && isLatinChar(chars[j])) cls[i] = 'L'; }
    else if (chars[i] === ')') { let j = i - 1; while (j >= 0 && chars[j] === ' ') j--; if (j >= 0 && isLatinChar(chars[j])) cls[i] = 'L'; }
  }
  const runs: Run[] = [];
  chars.forEach((c, i) => {
    const kind = cls[i];
    const arabic = kind === 'A';
    const neutral = kind === 'N';
    const last = runs[runs.length - 1];
    const sameKind = last ? (last.neutral ? neutral : last.arabic === arabic && !neutral) : false;
    if (last && sameKind) last.text += c;
    else runs.push(neutral ? { text: c, arabic: false, neutral: true } : { text: c, arabic });
  });
  return runs;
}
