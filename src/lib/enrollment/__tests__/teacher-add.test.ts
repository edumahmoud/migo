import { describe, expect, it } from 'bun:test';
import { decideTeacherAddStatus, TEACHER_ADD_METHOD } from '../teacher-add';
import { effectiveJoinPrice } from '../join-by-code';

describe('teacher-added enrolments need approval for a paid course', () => {
  it('a free course opens immediately', () => {
    expect(decideTeacherAddStatus(0)).toBe('approved');
    expect(decideTeacherAddStatus(null)).toBe('approved');
  });

  it('a paid course waits for an administrator', () => {
    expect(decideTeacherAddStatus(300)).toBe('pending');
    expect(decideTeacherAddStatus(0.5)).toBe('pending');
  });

  it('the plan price decides, not just the headline price', () => {
    const price = effectiveJoinPrice({ subjectPrice: 0, plans: [{ price: 400, is_active: true }] });
    expect(decideTeacherAddStatus(price)).toBe('pending');
  });

  it('records the method so the review screen can find these rows', () => {
    expect(TEACHER_ADD_METHOD).toBe('teacher_add');
  });
});
