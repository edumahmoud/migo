import { supabaseServer } from '@/lib/supabase-server';

/**
 * Returns the subset of the given teacher ids that currently have an active ban.
 * Used to hide a banned teacher's courses from the subscription catalogue and to
 * refuse new subscriptions. Already-enrolled students are never affected.
 */
export async function getBannedTeacherIds(teacherIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(teacherIds)].filter(Boolean);
  if (ids.length === 0) return new Set();
  const { data } = await supabaseServer
    .from('banned_users')
    .select('user_id, is_active, ban_until')
    .in('user_id', ids);
  const now = new Date();
  const banned = new Set<string>();
  for (const r of (data ?? []) as Array<{ user_id: string | null; is_active: boolean | null; ban_until: string | null }>) {
    if (!r.user_id) continue;
    if (r.is_active === false) continue;
    if (r.ban_until && new Date(r.ban_until) <= now) continue;
    banned.add(r.user_id);
  }
  return banned;
}
