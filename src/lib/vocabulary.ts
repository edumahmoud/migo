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
  /** The container a teacher publishes: a مقرر or a كورس. */
  container: { one: string; many: string };
  /** The unit inside it: a درس or a محاضرة. */
  lesson: { one: string; many: string };
  /** A live attendance session: a حصة or a محاضرة. */
  session: { one: string; many: string };
}

const AR: Record<'container' | 'course' | 'lesson' | 'lecture' | 'session', { one: string; many: string }> = {
  container: { one: 'مقرر', many: 'مقررات' },
  course: { one: 'كورس', many: 'كورسات' },
  lesson: { one: 'درس', many: 'دروس' },
  lecture: { one: 'محاضرة', many: 'محاضرات' },
  session: { one: 'حصة', many: 'حصص' },
};

const EN: Record<'container' | 'course' | 'lesson' | 'lecture' | 'session', { one: string; many: string }> = {
  container: { one: 'Course', many: 'Courses' },
  course: { one: 'Course', many: 'Courses' },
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
  const isCoach = titleId === 'instructor';
  const unit = isTeacher ? words.lesson : words.lecture;
  const session = isTeacher ? words.session : words.lecture;
  const container = isCoach ? words.course : words.container;
  return {
    container: { one: container.one, many: container.many },
    lesson: { one: unit.one, many: unit.many },
    session: { one: session.one, many: session.many },
  };
}

/** Does this title use the درس vocabulary (rather than محاضرة)? */
export function usesLessonVocabulary(titleId: string | null | undefined): boolean {
  return titleId === 'teacher';
}

/**
 * The canonical words the platform's own strings use, and what a title reads instead.
 *
 * The translation files keep one wording — the wording a student sees: محاضرة for a
 * unit, جلسة for a session, مقرر for the container. A teacher with a different title
 * reads their own words, and this swaps them in the rendered string. Doing it here
 * means one place changes, not three hundred call sites.
 */
// The platform's own strings are not consistent: a course card counts «دروس» while a
// lecture tab says «محاضرات», and the same split exists for the container. Both
// wordings are canonical, so both are normalised to the title's words.
const UNIT_WORDS = ['محاضرات', 'دروس', 'محاضرة', 'درس'] as const;
const SESSION_WORDS = ['جلسات', 'جلسة'] as const;
const CONTAINER_WORDS = ['مقررات', 'كورسات', 'مقرر', 'كورس'] as const;

function swap(text: string, from: string, to: string): string {
  if (from === to || !text.includes(from)) return text;
  // Arabic attaches the article and the conjunction to the word: «المحاضرة», «والمحاضرات».
  return text.split(from).join(to);
}

/** Rewrite the canonical nouns of one string into the vocabulary of a title. */
export function applyVocabulary(text: string, vocab: Vocabulary): string {
  let out = text;
  // Longest word first, so «محاضرات» is not left as «محاضرة» + «ت».
  for (const word of UNIT_WORDS) {
    out = swap(out, word, word.endsWith('ات') || word.endsWith('وس') ? vocab.lesson.many : vocab.lesson.one);
  }
  for (const word of SESSION_WORDS) {
    out = swap(out, word, word === 'جلسات' ? vocab.session.many : vocab.session.one);
  }
  for (const word of CONTAINER_WORDS) {
    out = swap(out, word, word.endsWith('ات') ? vocab.container.many : vocab.container.one);
  }
  return out;
}
