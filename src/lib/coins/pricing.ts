/**
 * What a Coins charge costs, in whole coins, and how many units an action consumed.
 *
 * These are TEST prices for sandbox work. They are deliberately not a commercial decision:
 * the shape (per unit, per page, per question) is what matters, and an admin can change the
 * numbers in one place when Mahmoud settles the real ones.
 */

export type CoinAction =
  | 'summary'          // تلخيص محتوى
  | 'ai_format'        // تنقية/تنسيق نص بالذكاء الاصطناعي
  | 'study_quiz'       // اختبار من ملخص
  | 'ai_question'      // سؤال من بنك الأسئلة بالذكاء الاصطناعي
  | 'translate'        // ترجمة
  | 'ocr_page'        // صفحة استخراج بالذكاء الاصطناعي
  | 'study_grade'      // تصحيح سؤال في اختبار مذاكرة
  | 'study_explain';   // شرح إجابة في اختبار مذاكرة

interface ActionSpec {
  /** Coins per one unit of this action. */
  perUnit: number;
  /** What one unit is, for the UI and for the server-side count. */
  unit: 'job' | 'question' | 'page' | '1000_chars';
  /** Smallest charge, so a tiny job still costs something. */
  minCoins: number;
  labelAr: string;
}

export const COIN_ACTIONS: Record<CoinAction, ActionSpec> = {
  summary:     { perUnit: 4, unit: '1000_chars', minCoins: 4, labelAr: 'تلخيص' },
  ai_format:   { perUnit: 2, unit: 'job',        minCoins: 2, labelAr: 'تنسيق نص' },
  study_quiz:  { perUnit: 2, unit: 'question',   minCoins: 2, labelAr: 'سؤال في اختبار المذاكرة' },
  ai_question: { perUnit: 2, unit: 'question',   minCoins: 2, labelAr: 'سؤال بالذكاء الاصطناعي' },
  translate:   { perUnit: 2, unit: '1000_chars', minCoins: 2, labelAr: 'ترجمة' },
  ocr_page:    { perUnit: 2, unit: 'page',       minCoins: 2, labelAr: 'صفحة استخراج' },
  study_grade:   { perUnit: 1, unit: 'job', minCoins: 1, labelAr: 'تصحيح سؤال (اختبار مذاكرة)' },
  study_explain: { perUnit: 1, unit: 'job', minCoins: 1, labelAr: 'شرح إجابة (اختبار مذاكرة)' },
};

/** Units are counted from the request, never from the client's own claim. */
export function unitsFor(action: CoinAction, input: { chars?: number; questions?: number; pages?: number }): number {
  const spec = COIN_ACTIONS[action];
  switch (spec.unit) {
    case '1000_chars': {
      const chars = Math.max(0, Math.floor(input.chars ?? 0));
      return Math.max(1, Math.ceil(chars / 1000));
    }
    case 'question': {
      const q = Math.max(0, Math.floor(input.questions ?? 0));
      return Math.max(1, q);
    }
    case 'page': {
      const p = Math.max(0, Math.floor(input.pages ?? 0));
      return Math.max(1, p);
    }
    case 'job':
    default:
      return 1;
  }
}

export function coinsFor(action: CoinAction, input: { chars?: number; questions?: number; pages?: number }): number {
  const spec = COIN_ACTIONS[action];
  return Math.max(spec.minCoins, spec.perUnit * unitsFor(action, input));
}

/** A stable idempotency key for one billable job, so a retry cannot charge twice. */
export function chargeRefKey(action: CoinAction, ref: string): string {
  return `${action}:${ref}`;
}
