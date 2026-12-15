import { describe, expect, test } from 'bun:test';
import { REFINE_SYSTEM, REFINE_USER, SUMMARY_SYSTEM } from '../prompts';

// The prompt is the only thing that stops the model from guessing, so the rules
// that took a real document to learn are pinned here.

const refine = REFINE_SYSTEM('محمود');
const summary = SUMMARY_SYSTEM('محمود');

describe('refine prompt rules', () => {
  test('numbers are never guessed', () => {
    expect(refine).toContain('الأرقام والنِّسب لا تُخمَّن أبداً');
    expect(refine).toContain('[رقم غير مقروء في الأصل]');
  });

  test('a name comes back only when the Arabic context pins it down', () => {
    expect(refine).toContain('إذا كان السياق العربي يحددها بلا لبس');
    expect(refine).toContain('[اسم غير مقروء في الأصل]');
    expect(refine).toContain('السياق القاطع');
    expect(refine).toContain('قائمة أمثلة مفتوحة');
    expect(refine).toContain('قاعدة تعلو على ما سبق');
    expect(refine).toContain('القائمة المفتوحة لا تُستعاد أبداً');
    expect(refine).toContain('لا تُضف أي جملة أو فكرة أو مثال');
    expect(refine).toContain('لا تُكمل النص إذا انتهى مبتوراً');
  });

  test('the model is told not to greet the student or write a preamble', () => {
    expect(refine).toContain('لا تخاطب المستخدم');
    expect(refine).not.toContain('باسمه في بداية التنقيح');
    expect(REFINE_USER('نص', 'محمود')).not.toContain('يا محمود');
    expect(REFINE_USER('نص', 'محمود')).toContain('بدون أي عبارة ترحيب');
  });

  test('the book’s quizzes stay blank', () => {
    expect(refine).toContain('لا تُجب عن أي سؤال اختبار');
    expect(refine).toContain('اترك فراغ الإجابة كما هو ( )');
  });
});

describe('summary prompt rules', () => {
  test('carries the same number and name rules', () => {
    expect(summary).toContain('الأرقام والنِّسب لا تُخمَّن أبداً');
    expect(summary).toContain('[رقم غير مقروء في الأصل]');
    expect(summary).toContain('[اسم غير مقروء في الأصل]');
    expect(summary).toContain('إذا حددها السياق العربي بلا لبس');
  });

  test('does not answer quiz questions', () => {
    expect(summary).toContain('لا تُجب عن أسئلة الاختبارات');
  });
});
