import { describe, expect, it } from 'bun:test';
import { unitState, unitsState } from '@/lib/unit-completion';

// A unit counts complete when its own threshold is met by its quizzes (each quiz once, best attempt,
// a quiz never taken counts 0), or - with no quizzes - by the share of completed lessons. With no
// threshold set it completes the way it always did: every lesson completed.

const lessons = [
  { id: 'l1', unit_id: 'u1' },
  { id: 'l2', unit_id: 'u1' },
  { id: 'l3', unit_id: 'u2' },
];
const quizzes = [
  { id: 'q1', lesson_id: 'l1', unit_id: 'u1', pass_threshold: 60 },
  { id: 'q2', lesson_id: 'l2', unit_id: 'u1', pass_threshold: 60 },
  { id: 'q3', lesson_id: 'l3', unit_id: 'u2', pass_threshold: 60 },
];

describe('unit completion by the unit threshold', () => {
  it('is incomplete below the threshold', () => {
    const state = unitState({
      unit: { id: 'u1', pass_threshold: 60 },
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 5, total: 10 }, { quiz_id: 'q2', score: 6, total: 10 }],
      completedLessonIds: new Set(['l1', 'l2']),
    });
    expect(state.pct).toBe(55);
    expect(state.complete).toBe(false);
  });

  it('is complete exactly at the threshold', () => {
    const state = unitState({
      unit: { id: 'u1', pass_threshold: 60 },
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 6, total: 10 }, { quiz_id: 'q2', score: 6, total: 10 }],
      completedLessonIds: new Set(),
    });
    expect(state.pct).toBe(60);
    expect(state.complete).toBe(true);
  });

  it('is complete above the threshold, and a quiz never taken counts as zero', () => {
    const state = unitState({
      unit: { id: 'u1', pass_threshold: 60 },
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 10, total: 10 }],
      completedLessonIds: new Set(['l1', 'l2']),
    });
    expect(state.pct).toBe(50);
    expect(state.complete).toBe(false);

    const both = unitState({
      unit: { id: 'u1', pass_threshold: 60 },
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 10, total: 10 }, { quiz_id: 'q2', score: 10, total: 10 }],
      completedLessonIds: new Set(['l1', 'l2']),
    });
    expect(both.pct).toBe(100);
    expect(both.complete).toBe(true);
  });

  it('uses the best attempt, not the last one', () => {
    const state = unitState({
      unit: { id: 'u1', pass_threshold: 60 },
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 2, total: 10 }, { quiz_id: 'q1', score: 9, total: 10 }, { quiz_id: 'q2', score: 6, total: 10 }],
      completedLessonIds: new Set(),
    });
    expect(state.pct).toBe(75);
    expect(state.complete).toBe(true);
  });

  it('with no threshold set, completes only when every lesson is completed', () => {
    const partial = unitState({
      unit: { id: 'u1', pass_threshold: null },
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 10, total: 10 }, { quiz_id: 'q2', score: 10, total: 10 }],
      completedLessonIds: new Set(['l1']),
    });
    expect(partial.complete).toBe(false);

    const all = unitState({
      unit: { id: 'u1', pass_threshold: null },
      lessons, quizzes,
      scores: [],
      completedLessonIds: new Set(['l1', 'l2']),
    });
    expect(all.complete).toBe(true);
  });

  it('falls back to completed lessons when the unit has no quizzes', () => {
    const half = unitState({
      unit: { id: 'u1', pass_threshold: 50 },
      lessons, quizzes: [],
      scores: [],
      completedLessonIds: new Set(['l1']),
    });
    expect(half.source).toBe('lessons');
    expect(half.pct).toBe(50);
    expect(half.complete).toBe(true);
  });

  it('reports every unit at once', () => {
    const states = unitsState({
      units: [{ id: 'u1', pass_threshold: 60 }, { id: 'u2', pass_threshold: 60 }],
      lessons, quizzes,
      scores: [{ quiz_id: 'q1', score: 6, total: 10 }, { quiz_id: 'q2', score: 6, total: 10 }],
      completedLessonIds: new Set(),
    });
    expect(states.get('u1')?.complete).toBe(true);
    expect(states.get('u2')?.complete).toBe(false);
  });
});
