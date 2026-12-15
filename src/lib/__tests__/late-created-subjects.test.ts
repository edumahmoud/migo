import { describe, expect, test } from 'bun:test';
import { keepLateCreatedSubjects } from '@/lib/subjects/late-created';

type Row = { id: string; created_at: string };
const row = (id: string, at: string): Row => ({ id, created_at: at });

describe('a background refresh must not hide a course that was just created', () => {
  const fetchStartedAt = Date.parse('2026-12-15T01:00:00Z');

  test('a read that started before the insert does not drop the new course', () => {
    const fetched = [row('old', '2026-12-01T00:00:00Z')];
    const current = [row('new', '2026-12-15T01:00:01Z'), row('old', '2026-12-01T00:00:00Z')];
    expect(keepLateCreatedSubjects(fetched, current, fetchStartedAt).map((r) => r.id)).toEqual(['new', 'old']);
  });

  test('a course deleted elsewhere still leaves the list', () => {
    const fetched = [row('old', '2026-12-01T00:00:00Z')];
    const current = [row('gone', '2026-12-01T00:00:00Z'), row('old', '2026-12-01T00:00:00Z')];
    expect(keepLateCreatedSubjects(fetched, current, fetchStartedAt).map((r) => r.id)).toEqual(['old']);
  });

  test('a fresh list that already has the course is returned untouched', () => {
    const fetched = [row('new', '2026-12-15T01:00:01Z')];
    const current = [row('new', '2026-12-15T01:00:01Z')];
    expect(keepLateCreatedSubjects(fetched, current, fetchStartedAt)).toBe(fetched);
  });
});
