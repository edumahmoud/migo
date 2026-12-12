import { describe, expect, test } from 'bun:test';
import ar from '@/i18n/messages/ar.json';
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

describe('vocabulary rewrites whole content nouns, not role names', () => {
  test('the exact T-84 dashboard label stays intact with no academic title', () => {
    expect(applyVocabulary(ar.teacher.dashboardLabel, vocabularyForTitle(null))).toBe('لوحة تحكم المدرس');
  });

  test('role nouns stay intact in both vocabularies, including attached articles and conjunctions', () => {
    const roles = 'المدرس والمدرسة والمدرسون وللمدرسين والمحاضر والمحاضِرة والمدرب';
    for (const title of ['teacher', 'instructor', null]) {
      expect(applyVocabulary(roles, vocabularyForTitle(title))).toBe(roles);
    }
  });

  test('the content words still translate in both directions, with Arabic particles and punctuation', () => {
    expect(applyVocabulary('المدرس: الدرس، والدروس؛ بالدرس وللدرس. الجلسة والمقررات', vocabularyForTitle('instructor')))
      .toBe('المدرس: المحاضرة، والمحاضرات؛ بالمحاضرة وللمحاضرة. المحاضرة والكورسات');
    expect(applyVocabulary('المحاضر: المحاضرة، والمحاضرات؛ بالمحاضرة وللمحاضرة. الجلسة والكورسات', vocabularyForTitle('teacher')))
      .toBe('المحاضر: الدرس، والدروس؛ بالدرس وللدرس. الحصة والمقررات');
  });

  test('a known possessive is preserved, while longer unrelated words stay unchanged', () => {
    expect(applyVocabulary('درسك ودروسك، مدرستك ومدرسك', vocabularyForTitle(null)))
      .toBe('محاضرتك ومحاضراتك، مدرستك ومدرسك');
    expect(applyVocabulary('مقرراتي، مقرراتهم، المقررة', vocabularyForTitle('instructor')))
      .toBe('كورساتي، كورساتهم، المقررة');
  });
});
