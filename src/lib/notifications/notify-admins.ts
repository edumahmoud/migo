import { supabaseServer } from '@/lib/supabase-server';
import { notifyUsers } from '@/lib/notifications-service';

/**
 * Notify every administrator (admin + superadmin) in one call.
 *
 * The grant queue is the admins' inbox: a teacher handing a student a seat with
 * no order, or asking for a paid activation, is useless if nobody on the admin
 * side is told it happened. Returns how many admins were reached so a caller can
 * log a zero instead of assuming delivery.
 */
export async function notifyAdmins(
  type: string,
  title: string,
  message: string,
  link?: string,
): Promise<number> {
  const { data, error } = await supabaseServer
    .from('users')
    .select('id')
    .in('role', ['admin', 'superadmin']);
  if (error) {
    console.error('[notify-admins] admin lookup failed:', error.message);
    return 0;
  }
  const ids = ((data ?? []) as Array<{ id: string }>).map((u) => u.id).filter(Boolean);
  if (ids.length === 0) return 0;
  await notifyUsers(ids, type, title, message, link);
  return ids.length;
}
