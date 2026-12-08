/**
 * Lesson image cleanup helpers.
 *
 * Images uploaded from the lesson editor land in the `lesson-images` bucket at
 * `lessons/{subjectId}/{userId}/{timestamp}_{name}` — the path carries no
 * lesson id, so a lesson's own files cannot be told apart from its neighbours'
 * by path. The only reliable record of which image belongs to which lesson is
 * the lesson's own content: the editor writes the public URL into content_json
 * and content_html, and published lessons keep a copy in published_json.
 *
 * So deletion works from references, never from a folder listing: collect the
 * paths this lesson references, drop any path another lesson still references,
 * and remove only what is left.
 */

export const LESSON_IMAGE_BUCKET = 'lesson-images';

const PUBLIC_URL_MARKER = `/storage/v1/object/public/${LESSON_IMAGE_BUCKET}/`;
const PATH_END = /["'\s<>)\\?#]/;
// The upload route hands back the authorized serving route for the private
// bucket: /api/files/serve?bucket=lesson-images&path=<encoded path>.
const SERVE_URL_MARKER = '/api/files/serve?';
const SERVE_QUERY_END = /["'\s<>)\\#]/;

/** Every `lesson-images` storage path referenced by the given content values. */
export function collectLessonImagePaths(values: Array<unknown>): string[] {
  const found = new Set<string>();

  const scanString = (value: string) => {
    let index = value.indexOf(PUBLIC_URL_MARKER);
    while (index !== -1) {
      const rest = value.slice(index + PUBLIC_URL_MARKER.length);
      const end = rest.search(PATH_END);
      const raw = end === -1 ? rest : rest.slice(0, end);
      let path = raw;
      try {
        path = decodeURIComponent(raw);
      } catch {
        // Keep the raw value when it is not valid percent-encoding.
      }
      if (path.startsWith('lessons/') && !path.includes('..')) found.add(path);
      index = value.indexOf(PUBLIC_URL_MARKER, index + PUBLIC_URL_MARKER.length);
    }

    let serveIndex = value.indexOf(SERVE_URL_MARKER);
    while (serveIndex !== -1) {
      const rest = value.slice(serveIndex + SERVE_URL_MARKER.length);
      const end = rest.search(SERVE_QUERY_END);
      // HTML attributes carry the query with &amp; between parameters.
      const query = (end === -1 ? rest : rest.slice(0, end)).replace(/&amp;/g, '&');
      const params = new URLSearchParams(query);
      const path = params.get('path');
      if (params.get('bucket') === LESSON_IMAGE_BUCKET && path && path.startsWith('lessons/') && !path.includes('..')) {
        found.add(path);
      }
      serveIndex = value.indexOf(SERVE_URL_MARKER, serveIndex + SERVE_URL_MARKER.length);
    }
  };

  const walk = (value: unknown) => {
    if (typeof value === 'string') {
      scanString(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === 'object') {
      Object.values(value as Record<string, unknown>).forEach(walk);
    }
  };

  values.forEach(walk);
  return Array.from(found);
}

/**
 * The paths that may be removed: the lesson's own references minus every path
 * another lesson still references.
 */
export function selectDeletablePaths(ownPaths: string[], referencedElsewhere: Iterable<string>): string[] {
  const keep = new Set(referencedElsewhere);
  return ownPaths.filter((path) => !keep.has(path));
}

/** Remove paths in batches of `batchSize` (the storage API caps a single call). */
export async function removeLessonImages(
  paths: string[],
  remove: (batch: string[]) => Promise<{ error: { message: string } | null }>,
  batchSize = 100,
): Promise<{ removed: string[]; failed: string[] }> {
  const removed: string[] = [];
  const failed: string[] = [];

  for (let index = 0; index < paths.length; index += batchSize) {
    const batch = paths.slice(index, index + batchSize);
    const { error } = await remove(batch);
    if (error) failed.push(...batch);
    else removed.push(...batch);
  }

  return { removed, failed };
}
