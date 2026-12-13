import { describe, expect, it } from 'bun:test';
import { gateResult, isPass, lockedByGate, normalizeGateMode } from '../quiz-gate';

const score = (quiz_id: string, s: number, t: number) => ({ quiz_id, score: s, total: t });

describe('what a gate quiz blocks', () => {
  it('keeps the default at a warning only', () => {
    expect(normalizeGateMode(undefined)).toBe('warn');
    expect(normalizeGateMode('anything else')).toBe('warn');
    expect(normalizeGateMode('next_unit')).toBe('next_unit');
  });

  it('a quiz that is not a gate never blocks, whatever its mode says', () => {
    const r = gateResult({ id: 'q1', is_gate: false, gate_mode: 'next_unit' }, []);
    expect(r.passed).toBe(true);
    expect(r.mode).toBe('warn');
  });

  it('a gate quiz in warning mode blocks nothing either', () => {
    const r = gateResult({ id: 'q1', is_gate: true, gate_mode: 'warn' }, []);
    expect(r.passed).toBe(true);
  });

  it('an unpassed gate reports not passed and keeps its mode', () => {
    const r = gateResult({ id: 'q1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }, [score('q1', 3, 10)]);
    expect(r.passed).toBe(false);
    expect(r.mode).toBe('next_lesson');
  });

  it('a passed gate reports passed', () => {
    const r = gateResult({ id: 'q1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 }, [score('q1', 7, 10)]);
    expect(r.passed).toBe(true);
  });

  it('judges by the best attempt, not the last one', () => {
    const r = gateResult({ id: 'q1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 }, [score('q1', 9, 10), score('q1', 2, 10)]);
    expect(r.passed).toBe(true);
  });

  it('falls back to the one default mark, 60, when the quiz sets no threshold', () => {
    expect(isPass(6, 10, null)).toBe(true);
    expect(isPass(5, 10, null)).toBe(false);
    expect(isPass(0, 0, 60)).toBe(false);
  });
});

describe('which units and lessons a gate locks', () => {
  const units = [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }];
  const lessons = [
    { id: 'l1', unit_id: 'u1' },
    { id: 'l2', unit_id: 'u1' },
    { id: 'l3', unit_id: 'u1' },
    { id: 'l4', unit_id: 'u2' },
  ];

  it('locks nothing in warning mode', () => {
    const out = lockedByGate({
      units, lessons,
      quizzes: [{ id: 'q1', unit_id: 'u1', lesson_id: 'l1', is_gate: true, gate_mode: 'warn', pass_threshold: 60 }],
      scores: [],
    });
    expect([...out.units]).toEqual([]);
    expect([...out.lessons]).toEqual([]);
  });

  it('locks the lessons after the gated one, inside its unit only', () => {
    const out = lockedByGate({
      units, lessons,
      quizzes: [{ id: 'q1', unit_id: 'u1', lesson_id: 'l1', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }],
      scores: [score('q1', 1, 10)],
    });
    expect([...out.lessons].sort()).toEqual(['l2', 'l3']);
    expect([...out.units]).toEqual([]);
  });

  it('locks every later unit for next_unit, and nothing when passed', () => {
    const quiz = { id: 'q1', unit_id: 'u1', lesson_id: 'l1', is_gate: true, gate_mode: 'next_unit', pass_threshold: 60 };
    const locked = lockedByGate({ units, lessons, quizzes: [quiz], scores: [score('q1', 2, 10)] });
    expect([...locked.units].sort()).toEqual(['u2', 'u3']);
    const passed = lockedByGate({ units, lessons, quizzes: [quiz], scores: [score('q1', 6, 10)] });
    expect([...passed.units]).toEqual([]);
  });

  it('a lesson-scoped gate whose lesson is unknown locks nothing rather than everything', () => {
    const out = lockedByGate({
      units, lessons,
      quizzes: [{ id: 'q1', unit_id: 'u1', lesson_id: 'gone', is_gate: true, gate_mode: 'next_lesson', pass_threshold: 60 }],
      scores: [],
    });
    expect([...out.lessons]).toEqual([]);
  });
});
