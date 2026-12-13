import { supabaseServer } from '@/lib/supabase-server';
import { resolveAdminCapabilities } from '@/lib/permissions/capabilities';

/**
 * Read one admin's capability rows and turn them into what they hold.
 *
 * A failed read denies: granting everything because the database did not answer would turn an
 * outage into a permission. The rows live in supervisor_capabilities, which is the table the
 * screen has always written; the name is the old one, the meaning is now "capabilities of an
 * admin".
 */
export async function readAdminCapabilities(
  userId: string,
): Promise<{ capabilities: string[]; full_access: boolean; failed: boolean }> {
  const { data, error } = await supabaseServer
    .from('supervisor_capabilities')
    .select('capability')
    .eq('user_id', userId);
  if (error) return { capabilities: [], full_access: false, failed: true };
  const rows = ((data ?? []) as { capability: string }[]).map((r) => r.capability);
  return { ...resolveAdminCapabilities(rows), failed: false };
}
