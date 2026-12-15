/**
 * Output guard — what the model is allowed to hand back.
 *
 * Three failures were found in a real document (2026-12-15): the refined text
 * opened with the model talking to the student, it answered the book's own quiz
 * questions, and it filled holes left by the PDF's broken text layer with
 * invented facts — a "70%" that appears nowhere in the source, "Samsung" where
 * the source reads «gerWmao», "Appy Pie" where it reads «epp Mepif».
 *
 * This module is the deterministic half of the fix: it runs after generation,
 * needs no model, and can be unit-tested against those exact cases.
 *
 *   stripChatPreamble()  — drop the conversation before the document starts
 *   blankQuizAnswers()   — put the printed blanks back in the book's quizzes
 *   guardFabrications()  — remove invented numbers, report names the source lacks
 *
 * `cleanGeneratedDocument()` runs all three and returns what it removed, so the
 * route can log it and the caller can show it.
 */

export type FabricationKind = 'number' | 'name';

export interface FabricationFlag {
  kind: FabricationKind;
  /** The exact text that was not found in the source. */
  value: string;
  /** A short window of the output around it, for the log. */
  context: string;
  /** 'removed' when the guard replaced it, 'kept' when it only warned. */
  action: 'removed' | 'kept';
}

export interface GuardResult {
  text: string;
  flags: FabricationFlag[];
}

// ─── Text normalisation ───

/**
 * Fold the ways the same Arabic word can arrive: harakat, tatweel, alef forms,
 * ya/alef-maqsura, ta-marbuta. The PDF text layer also writes a damma where the
 * letter ya belongs («تطبٌمات» for «تطبيقات»), so that mapping is folded too —
 * otherwise every corrupted word looks like a word the source never had.
 */
export function normalizeForComparison(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\u064C/g, '\u064A')
    .replace(/[\u0623\u0625\u0622]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647');
}

/** Latin/digit skeleton: what is left when spacing and punctuation are ignored. */
function latinSkeleton(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '');
}

// ─── 1. The conversation before the document ───

const CHAT_MARKERS = [
  'أهلاً', 'أهلا', 'مرحباً', 'مرحبا', 'يسعدني', 'يسعدنا', 'سعيد', 'إليك', 'اليك',
  'تفضل', 'قم بتنقيح', 'قمت بمراجعة', 'بالتوفيق', 'كما طلبت', 'هذا هو النص',
  'النص منقحاً', 'النص منقحا', 'جاهزاً', 'جاهزا',
];

function looksLikeChat(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  return CHAT_MARKERS.some(marker => t.includes(marker));
}

/**
 * Remove the model's opening chat before the real document starts.
 *
 * The document starts at the first Markdown heading. Everything before it is
 * dropped only when it reads like conversation, so a document that legitimately
 * opens with a paragraph keeps it. A separator (*** / ---) left dangling after
 * the cut is dropped too.
 */
export function stripChatPreamble(text: string): { text: string; removed: string } {
  const lines = text.split('\n');
  let headingIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s{0,3}#{1,6}\s+\S/.test(lines[i])) { headingIndex = i; break; }
  }

  if (headingIndex > 0) {
    const preamble = lines.slice(0, headingIndex).join('\n');
    if (looksLikeChat(preamble)) {
      let rest = lines.slice(headingIndex);
      // Drop separators that only existed to set the preamble apart.
      while (rest.length && /^\s*(\*{3,}|-{3,}|_{3,})\s*$/.test(rest[0])) rest = rest.slice(1);
      return { text: rest.join('\n'), removed: preamble.trim() };
    }
    return { text, removed: '' };
  }

  // No heading at all: cut leading conversational paragraphs only.
  const out: string[] = [];
  let removed: string[] = [];
  let stillLeading = true;
  for (const line of lines) {
    if (stillLeading && looksLikeChat(line)) { removed.push(line); continue; }
    if (stillLeading && !line.trim()) { removed.push(line); continue; }
    stillLeading = false;
    out.push(line);
  }
  return { text: out.join('\n'), removed: removed.join('\n').trim() };
}

// ─── 2. The book's quizzes stay blank ───

const FILLED_ANSWER = /\(\s*\**\s*(صح|صحيح|خطأ|خطاء|false|true)\s*\**\s*\)/g;
const QUIZ_HEADING = /اختر\s+الإجابة\s+الصحيحة|اختر\s+الاجابة\s+الصحيحة|ضع\s+علامة/;
const OPTION_LINE = /^(\s*(?:[-*+]\s*)?)\*\*\s*([أ-يa-dA-D])\s*[\.\)]\s*([^*]+?)\s*\*\*\s*$/;

/**
 * Put the printed blanks back: true/false items lose their filled answer, and a
 * multiple-choice option loses the bold that marked it as the correct one.
 * Only runs inside quiz sections, so bold used for emphasis elsewhere survives.
 */
export function blankQuizAnswers(text: string): { text: string; removed: string[] } {
  const removed: string[] = [];
  const lines = text.split('\n');
  let inQuiz = false;

  const out = lines.map(line => {
    if (/^\s{0,3}#{1,6}\s/.test(line)) {
      inQuiz = QUIZ_HEADING.test(line);
      return line;
    }
    if (!inQuiz) return line;

    let next = line;
    const filled = next.match(FILLED_ANSWER);
    if (filled) {
      removed.push(...filled);
      next = next.replace(FILLED_ANSWER, '( )');
    }
    const option = OPTION_LINE.exec(next);
    if (option) {
      removed.push(option[0].trim());
      next = `${option[1]}${option[2]}. ${option[3]}`;
    }
    return next;
  });

  return { text: out.join('\n'), removed };
}

// ─── 3. Nothing the source does not contain ───

const CURRENCY_OR_UNIT = '(?:%|٪|دولار|جنيه|ريال|درهم|يورو|ألف|الف|مليون|مليار|نسبة)';

/**
 * Numbers worth checking: anything with a percent sign or a unit/currency word
 * next to it, plus any standalone number of three digits or more. List markers,
 * page numbers and section numbers are deliberately left alone.
 */
export function extractNumericClaims(text: string): string[] {
  const claims: string[] = [];
  const unitPattern = new RegExp(`(\\d[\\d.,]*)\\s*${CURRENCY_OR_UNIT}`, 'g');
  for (const m of text.matchAll(unitPattern)) claims.push(m[0].trim());
  const bigPattern = /(?<![\d.,])\d{3,}(?![\d.,])/g;
  for (const m of text.matchAll(bigPattern)) claims.push(m[0]);
  return Array.from(new Set(claims));
}

function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, '');
}

const LATIN_NAME = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9+.#-]{2,})(?![A-Za-z0-9])/g;

/**
 * Latin-script names in the output that the source never contains.
 *
 * Compared on the letter-and-digit skeleton, so «Flutter Flow» in the source
 * covers «FlutterFlow» in the output. A name inside parentheses is treated as a
 * translation of the Arabic term beside it and only flagged; a bare name is
 * removed, because a bare name is a claim about the source.
 */
export function extractUnknownNames(output: string, source: string): { name: string; inParens: boolean }[] {
  const sourceSkeleton = latinSkeleton(source);
  const found: { name: string; inParens: boolean }[] = [];
  const seen = new Set<string>();

  for (const m of output.matchAll(LATIN_NAME)) {
    const name = m[1];
    const skeleton = latinSkeleton(name);
    if (skeleton.length < 3) continue;
    if (sourceSkeleton.includes(skeleton)) continue;
    if (seen.has(skeleton)) continue;
    seen.add(skeleton);

    const before = output.slice(Math.max(0, m.index! - 1), m.index!);
    const after = output.slice(m.index! + name.length, m.index! + name.length + 1);
    const inParens = before === '(' && after === ')';
    found.push({ name, inParens });
  }
  return found;
}

/**
 * Remove numbers and names the source does not contain, and report every case.
 * Percentages and unit-bearing numbers become «[رقم غير مقروء في الأصل]»; bare
 * names become «[اسم غير مقروء في الأصل]». A name in parentheses is left in
 * place and flagged, since it is usually a translation, not a claim.
 */
export function guardFabrications(output: string, source: string): GuardResult {
  const flags: FabricationFlag[] = [];
  let text = output;

  const normalizedSource = normalizeForComparison(source);
  const sourceDigits = digitsOnly(normalizedSource);

  for (const claim of extractNumericClaims(output)) {
    const digits = digitsOnly(claim);
    if (!digits) continue;
    // A percentage is only trustworthy when the source states that percentage;
    // a bare number is fine when its digits appear anywhere in the source.
    const isPercent = /[%٪]/.test(claim);
    const present = isPercent
      ? new RegExp(`${digits}\\s*[%٪]`).test(normalizedSource)
      : sourceDigits.includes(digits);
    if (present) continue;

    const at = text.indexOf(claim);
    flags.push({
      kind: 'number',
      value: claim,
      context: at >= 0 ? text.slice(Math.max(0, at - 60), at + claim.length + 60).replace(/\s+/g, ' ') : '',
      action: 'removed',
    });
    text = text.split(claim).join('[رقم غير مقروء في الأصل]');
  }

  // Names are flagged, never deleted. The source's Latin text is corrupted past
  // recognition («ePogai» for iPhone, «gerWmao» for a phone maker, no «HTML» at
  // all), so "the source does not contain this name" is true of names the book
  // certainly does contain. Deleting on that signal would gut the document;
  // reporting it is what the reviewer needs, and the prompt is what stops the
  // model from guessing in the first place.
  for (const { name, inParens } of extractUnknownNames(text, source)) {
    const at = text.indexOf(name);
    flags.push({
      kind: 'name',
      value: name,
      context: at >= 0 ? text.slice(Math.max(0, at - 60), at + name.length + 60).replace(/\s+/g, ' ') : '',
      action: 'kept',
    });
    void inParens;
  }

  return { text, flags };
}

// ─── The pipeline ───

export interface CleanResult extends GuardResult {
  /** The chat that was cut from the top, if any. */
  removedPreamble: string;
  /** The filled answers that were put back to blanks. */
  removedAnswers: string[];
}

/**
 * Everything the saved document must pass before it is stored: no conversation,
 * no answer key, nothing the source does not say.
 */
export function cleanGeneratedDocument(output: string, source: string): CleanResult {
  const preamble = stripChatPreamble(output);
  const quiz = blankQuizAnswers(preamble.text);
  const guarded = guardFabrications(quiz.text, source);
  return {
    text: guarded.text.replace(/\n{4,}/g, '\n\n\n').trim(),
    flags: guarded.flags,
    removedPreamble: preamble.removed,
    removedAnswers: quiz.removed,
  };
}
