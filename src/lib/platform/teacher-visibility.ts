import { supabaseServer } from '@/lib/supabase-server';

/**
 * Platform switch: does a student browse every published teacher, or only the
 * teachers they are linked to?
 *
 * Stored on the single institution_settings row (same place as the refund
 * windows). Default is OFF — linked teachers only — and an admin turns it on
 * by hand; nothing flips it automatically. Teacher-code and course-code search
 * ignore this flag entirely: they answer the same way in both states.
 */
export const DEFAULT_SHOW_ALL_PUBLISHED_TEACHERS = false;

export async function getShowAllPublishedTeachers(): Promise<boolean> {
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('show_all_published_teachers')
      .limit(1)
      .maybeSingle();
    const value = (data as { show_all_published_teachers?: boolean | null } | null)?.show_all_published_teachers;
    return typeof value === 'boolean' ? value : DEFAULT_SHOW_ALL_PUBLISHED_TEACHERS;
  } catch {
    return DEFAULT_SHOW_ALL_PUBLISHED_TEACHERS;
  }
}

/** Admin-only write. The value is a plain boolean; there is no range to check. */
export async function setShowAllPublishedTeachers(value: boolean): Promise<{ ok: boolean; error?: string }> {
  const { data: row, error: readError } = await supabaseServer
    .from('institution_settings')
    .select('id')
    .limit(1)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!row) return { ok: false, error: 'missing_row' };

  const { error } = await supabaseServer
    .from('institution_settings')
    .update({ show_all_published_teachers: Boolean(value) })
    .eq('id', (row as { id: string }).id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
