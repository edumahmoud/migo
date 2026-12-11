/**
 * The words a teacher's own title puts on the platform.
 *
 * A title is stored on `users.title_id` and edited in Settings. It decides what the
 * platform calls things for that teacher:
 *
 *   teacher (مدرس)  → the unit is a درس, and an attendance session is a حصة
 *   everything else → the unit is a محاضرة, and so is the session
 *
 * So exactly one title reads differently: مدرس. مدرب and every academic title speak
 * of محاضرات, which is why there is no branch for them.
 *
 * «مدرب» already exists as the `instructor` title (titles.instructor), so no new
 * value is needed on the field.
 *
 * Only the two nouns change; every other word stays as it is. The strings are not
 * rewritten per teacher in the translation files — the caller swaps the noun at
 * render time, so a key is never duplicated and nothing breaks when a title changes.
 */

export type TeacherTitleId =
  | 'teacher'
  | 'instructor'
  | 'dr'
  | 'prof'
  | 'assoc_prof'
  | 'assist_prof'
  | 'lecturer'
  | 'teaching_assist';

export interface Vocabulary {
  /** The unit inside a course: a درس or a محاضرة. */
  lesson: { one: string; many: string };
  /** A live attendance session: a حصة or a محاضرة. */
  session: { one: string; many: string };
}

const AR: Record<'lesson' | 'lecture' | 'session', { one: string; many: string }> = {
  lesson: { one: 'درس', many: 'دروس' },
  lecture: { one: 'محاضرة', many: 'محاضرات' },
  session: { one: 'حصة', many: 'حصص' },
};

const EN: Record<'lesson' | 'lecture' | 'session', { one: string; many: string }> = {
  lesson: { one: 'Lesson', many: 'Lessons' },
  lecture: { one: 'Lecture', many: 'Lectures' },
  session: { one: 'Session', many: 'Sessions' },
};

/**
 * The vocabulary for a title. An unknown or missing title is treated like any
 * other title: محاضرات. That keeps a teacher who never picked one on the safe side.
 */
export function vocabularyForTitle(titleId: string | null | undefined, locale: 'ar' | 'en' = 'ar'): Vocabulary {
  const words = locale === 'en' ? EN : AR;
  const isTeacher = titleId === 'teacher';
  const unit = isTeacher ? words.lesson : words.lecture;
  const session = isTeacher ? words.session : words.lecture;
  return { lesson: { one: unit.one, many: unit.many }, session: { one: session.one, many: session.many } };
}

/** Does this title use the درس vocabulary (rather than محاضرة)? */
export function usesLessonVocabulary(titleId: string | null | undefined): boolean {
  return titleId === 'teacher';
}
