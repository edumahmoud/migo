import { describe, expect, test } from 'bun:test';
import { applyVocabulary, usesLessonVocabulary, vocabularyForTitle } from '@/lib/vocabulary';

describe('vocabulary by teacher title', () => {
  test('مدرس works in lessons and takes attendance in a حصة', () => {
    const v = vocabularyForTitle('teacher');
    expect(v.lesson.one).toBe('درس');
    expect(v.session.one).toBe('حصة');
  });

  test('مدرب (the instructor title) speaks of محاضرات, unit and session alike', () => {
    const v = vocabularyForTitle('instructor');
    expect(v.lesson.one).toBe('محاضرة');
    expect(v.session.one).toBe('محاضرة');
  });

  test('every other title speaks of محاضرات', () => {
    for (const title of ['instructor', 'dr', 'prof', 'assoc_prof', 'assist_prof', 'lecturer', 'teaching_assist', null, undefined, 'nonsense']) {
      const v = vocabularyForTitle(title as string | null | undefined);
      expect(v.lesson.one).toBe('محاضرة');
      expect(v.session.one).toBe('محاضرة');
    }
  });

  test('the English side follows the same split', () => {
    expect(vocabularyForTitle('teacher', 'en').session.one).toBe('Session');
    expect(vocabularyForTitle('instructor', 'en').lesson.many).toBe('Lectures');
    expect(vocabularyForTitle('dr', 'en').lesson.one).toBe('Lecture');
  });

  test('only مدرس uses the lesson vocabulary', () => {
    expect(usesLessonVocabulary('teacher')).toBe(true);
    expect(usesLessonVocabulary('instructor')).toBe(false);
    expect(usesLessonVocabulary('dr')).toBe(false);
    expect(usesLessonVocabulary(null)).toBe(false);
  });

  test('a مدرس reads دروس and حصص, and keeps مقرر', () => {
    const v = vocabularyForTitle('teacher');
    expect(applyVocabulary('إضافة محاضرة', v)).toBe('إضافة درس');
    expect(applyVocabulary('إجمالي الجلسات', v)).toBe('إجمالي الحصص');
    expect(applyVocabulary('المقررات', v)).toBe('المقررات');
  });

  test('a مدرب reads كورسات, and محاضرات for both the unit and the session', () => {
    const v = vocabularyForTitle('instructor');
    expect(applyVocabulary('إضافة محاضرة', v)).toBe('إضافة محاضرة');
    expect(applyVocabulary('إجمالي الجلسات', v)).toBe('إجمالي المحاضرات');
    expect(applyVocabulary('المقررات', v)).toBe('الكورسات');
  });

  test('any other title keeps محاضرات and مقرر', () => {
    const v = vocabularyForTitle('dr');
    expect(applyVocabulary('إجمالي الجلسات', v)).toBe('إجمالي المحاضرات');
    expect(applyVocabulary('المقررات', v)).toBe('المقررات');
  });
});
