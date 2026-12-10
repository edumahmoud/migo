/**
 * One account per device, with an admin escape hatch.
 *
 * A phone or a family tablet can be used by more than one account, and until now
 * nothing recorded it: the account holder could not see that their account had been
 * opened somewhere else, and a shared device looked exactly like a stolen one.
 *
 * The default is one account per device. A device an admin marks `is_shared` (a
 * family tablet, a lab machine) may carry several. Like the session check, this
 * records first: nothing is refused until `session_policy.enforcement` says so, and
 * every failure here is "no opinion" — never a reason to lock someone out.
 */

import type { NextRequest } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { describeRequestDevice } from '@/lib/audit-context';

export type DeviceOutcome =
  | 'registered'     // first time this device is seen
  | 'same'           // the same account as before
  | 'shared'         // an admin-marked shared device: several accounts on purpose
  | 'switch-logged'  // another account used it; recorded, allowed while not enforcing
  | 'refused'        // another account holds it and the policy enforces
  | 'unknown';       // no device id on the request

export interface DeviceAccount {
  deviceId: string;
  userId: string;
  isShared: boolean;
  previousUser: string | null;
  switchedAt: string | null;
  lastSeen: string | null;
}

/** Claim this request's device for the account behind it. Never throws. */
export async function claimRequestDevice(request: NextRequest, userId: string): Promise<DeviceOutcome | null> {
  try {
    const deviceId = describeRequestDevice(request).deviceId;
    if (!deviceId) return 'unknown';
    const { data, error } = await supabaseServer.rpc('device_claim', {
      p_user: userId,
      p_device: deviceId,
    });
    if (error || !data) return null;
    const outcome = (data as { outcome?: string }).outcome;
    if (
      outcome === 'registered' || outcome === 'same' || outcome === 'shared' ||
      outcome === 'switch-logged' || outcome === 'refused' || outcome === 'unknown'
    ) {
      return outcome;
    }
    return null;
  } catch {
    return null;
  }
}

/** Mark a device as shared (or not). Admin action; the default is not shared. */
export async function setDeviceShared(deviceId: string, shared: boolean, adminId: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseServer.rpc('device_set_shared', {
      p_device: deviceId,
      p_shared: shared,
      p_admin: adminId,
    });
    if (error) return false;
    return (data as { updated?: boolean })?.updated === true;
  } catch {
    return false;
  }
}

/** One device record, for the admin screen. */
export async function getDeviceAccount(deviceId: string): Promise<DeviceAccount | null> {
  try {
    const { data, error } = await supabaseServer
      .from('device_accounts')
      .select('device_id, user_id, is_shared, previous_user, switched_at, last_seen')
      .eq('device_id', deviceId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as Record<string, unknown>;
    return {
      deviceId: String(row.device_id),
      userId: String(row.user_id),
      isShared: row.is_shared === true,
      previousUser: (row.previous_user as string | null) ?? null,
      switchedAt: (row.switched_at as string | null) ?? null,
      lastSeen: (row.last_seen as string | null) ?? null,
    };
  } catch {
    return null;
  }
}
