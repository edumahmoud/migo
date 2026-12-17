import { describe, expect, mock, test } from 'bun:test';

/**
 * lesson-images lost its public SELECT policies on 2026-12-17: the bucket is
 * private and every read now goes through /api/files/serve. That route signs
 * nothing until canAccessFile() says yes, so this pins the branch that keeps
 * lesson images readable for signed-in users while the storage policies are gone.
 */

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: () => {
      throw new Error('lesson-images access must not need a table lookup');
    },
  },
}));

const { canAccessFile } = await import('@/lib/file-access');

describe('lesson image access after the public policies were dropped', () => {
  test('a signed-in user may read a lesson image', async () => {
    expect(await canAccessFile('user-1', 'lesson-images', 'lessons/sub-1/user-1/1_chart.png')).toBe(true);
  });

  test('a signed-in user may read a summary image from the same bucket', async () => {
    expect(await canAccessFile('user-1', 'lesson-images', 'summary-images/user-1/1_chart.jpg')).toBe(true);
  });

  test('traversal is refused before anything else runs', async () => {
    expect(await canAccessFile('user-1', 'lesson-images', '../../etc/passwd')).toBe(false);
    expect(await canAccessFile('user-1', 'lesson-images', '')).toBe(false);
  });

  test('a bucket nobody has a rule for is refused', async () => {
    expect(await canAccessFile('user-1', 'some-other-bucket' as never, 'x.png')).toBe(false);
  });
});
