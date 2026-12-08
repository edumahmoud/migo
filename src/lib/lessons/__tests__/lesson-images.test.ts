import { describe, expect, test } from 'bun:test';
import {
  collectLessonImagePaths,
  removeLessonImages,
  selectDeletablePaths,
} from '@/lib/lessons/lesson-images';

const url = (path: string) => `https://project.supabase.co/storage/v1/object/public/lesson-images/${path}`;

const SUBJECT = '11111111-1111-4111-8111-111111111111';
const TEACHER = '22222222-2222-4222-8222-222222222222';

describe('collectLessonImagePaths', () => {
  test('finds every lesson-images path in html and json content', () => {
    const html = `<p><img src="${url(`lessons/${SUBJECT}/${TEACHER}/1_a.png`)}" /></p>`;
    const json = {
      type: 'doc',
      content: [{ type: 'image', attrs: { src: url(`lessons/${SUBJECT}/${TEACHER}/2_b.jpg`) } }],
    };

    const paths = collectLessonImagePaths([html, json]);

    expect(paths.sort()).toEqual([
      `lessons/${SUBJECT}/${TEACHER}/1_a.png`,
      `lessons/${SUBJECT}/${TEACHER}/2_b.jpg`,
    ].sort());
  });

  test('ignores other buckets, duplicates and traversal', () => {
    const html = [
      `<img src="${url(`lessons/${SUBJECT}/${TEACHER}/1_a.png`)}">`,
      `<img src="${url(`lessons/${SUBJECT}/${TEACHER}/1_a.png`)}">`,
      `<img src="https://project.supabase.co/storage/v1/object/public/avatars/x.png">`,
      `<img src="${url('lessons/../secrets.png')}">`,
    ].join('');

    expect(collectLessonImagePaths([html])).toEqual([`lessons/${SUBJECT}/${TEACHER}/1_a.png`]);
  });
});

describe('collectLessonImagePaths with serve URLs', () => {
  const serve = (path: string) => `/api/files/serve?bucket=lesson-images&path=${encodeURIComponent(path)}`;
  const own = `lessons/${SUBJECT}/${TEACHER}/1_a.png`;

  test('finds the path in an html src, with &amp; between parameters', () => {
    const html = `<img src="${serve(own).replace('&', '&amp;')}">`;
    expect(collectLessonImagePaths([html])).toEqual([own]);
  });

  test('finds the path in json content and absolute serve urls', () => {
    const json = { type: 'image', attrs: { src: `https://lms.example${serve(own)}` } };
    expect(collectLessonImagePaths([json])).toEqual([own]);
  });

  test('handles both url formats in the same lesson', () => {
    const other = `lessons/${SUBJECT}/${TEACHER}/2_b.png`;
    const html = `<img src="${serve(own)}"><img src="${url(other)}">`;
    expect(collectLessonImagePaths([html]).sort()).toEqual([own, other].sort());
  });

  test('ignores other buckets, traversal and non-lesson paths', () => {
    const html = [
      `<img src="/api/files/serve?bucket=avatars&path=${encodeURIComponent(own)}">`,
      `<img src="${serve('lessons/../secrets.png')}">`,
      `<img src="${serve('other/x.png')}">`,
    ].join('');
    expect(collectLessonImagePaths([html])).toEqual([]);
  });
});

describe('deleting one lesson never removes another lesson\'s images', () => {
  // Lesson A and lesson B live in the same subject and share the same upload
  // folder; the path carries no lesson id, so only references tell them apart.
  const lessonA = [
    `lessons/${SUBJECT}/${TEACHER}/1_a.png`,
    `lessons/${SUBJECT}/${TEACHER}/2_shared.png`,
  ];
  const lessonB = [
    `lessons/${SUBJECT}/${TEACHER}/3_b.png`,
    `lessons/${SUBJECT}/${TEACHER}/2_shared.png`,
  ];

  test('keeps a path another lesson still references', () => {
    const own = collectLessonImagePaths([
      lessonA.map((p) => `<img src="${url(p)}">`).join(''),
    ]);
    const referencedElsewhere = collectLessonImagePaths([
      lessonB.map((p) => `<img src="${url(p)}">`).join(''),
    ]);

    const deletable = selectDeletablePaths(own, referencedElsewhere);

    expect(deletable).toEqual([`lessons/${SUBJECT}/${TEACHER}/1_a.png`]);
    expect(deletable).not.toContain(`lessons/${SUBJECT}/${TEACHER}/3_b.png`);
    expect(deletable).not.toContain(`lessons/${SUBJECT}/${TEACHER}/2_shared.png`);
  });

  test('deletes nothing when the lesson content references nothing', () => {
    expect(collectLessonImagePaths([null, undefined, '<p>نص فقط</p>'])).toEqual([]);
  });
});

describe('removeLessonImages', () => {
  test('removes in batches and reports failures', async () => {
    const calls: string[][] = [];
    const result = await removeLessonImages(
      ['a', 'b', 'c'],
      async (batch) => {
        calls.push(batch);
        return { error: batch.includes('b') ? { message: 'denied' } : null };
      },
      2,
    );

    expect(calls).toEqual([['a', 'b'], ['c']]);
    expect(result.removed).toEqual(['c']);
    expect(result.failed).toEqual(['a', 'b']);
  });
});
