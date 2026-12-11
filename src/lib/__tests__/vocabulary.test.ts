import { describe, expect, test } from 'bun:test';
import { usesLessonVocabulary, vocabularyForTitle } from '@/lib/vocabulary';

describe('vocabulary by teacher title', () => {
  test('مدرس works in lessons and takes attendance in a حصة', () => {
    const v = vocabularyForTitle('teacher');
    expect(v.lesson.one).toBe('درس');
    expect(v.session.one).toBe('حصة');
  });

  test('مدرب (the instructor title) works in lessons and takes attendance in a محاضرة', () => {
    const v = vocabularyForTitle('instructor');
    expect(v.lesson.one).toBe('درس');
    expect(v.session.one).toBe('محاضرة');
  });

  test('every other title speaks of محاضرات', () => {
    for (const title of ['dr', 'prof', 'assoc_prof', 'assist_prof', 'lecturer', 'teaching_assist', null, undefined, 'nonsense']) {
      const v = vocabularyForTitle(title as string | null | undefined);
      expect(v.lesson.one).toBe('محاضرة');
      expect(v.session.one).toBe('محاضرة');
    }
  });

  test('the English side follows the same split', () => {
    expect(vocabularyForTitle('teacher', 'en').session.one).toBe('Session');
    expect(vocabularyForTitle('instructor', 'en').lesson.many).toBe('Lessons');
    expect(vocabularyForTitle('dr', 'en').lesson.one).toBe('Lecture');
  });

  test('only مدرس and مدرب use the lesson vocabulary', () => {
    expect(usesLessonVocabulary('teacher')).toBe(true);
    expect(usesLessonVocabulary('instructor')).toBe(true);
    expect(usesLessonVocabulary('dr')).toBe(false);
    expect(usesLessonVocabulary(null)).toBe(false);
  });
});
