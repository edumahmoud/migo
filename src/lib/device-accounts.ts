/**
 * One account per device, with the admin's escape hatch.
 *
 * The device registry already exists (v161): it holds the first account that used a
 * device, and `is_shared` is the admin's mark for a family tablet or a lab machine,
 * set from the «الأجهزة المشتركة» screen. What was missing is a rule at sign-in —
 * nothing read that record, so a second account on the same device went unnoticed.
 *
 * This calls the rule in the database (`device_claim`, v273). It is a check, not a
 * counter: it reads the registry and compares, and the sign-in counter (`uses`) moves
 * only in `device_register` at login. Like the session check it records first: nothing
 * is refused until `session_policy.enforcement` says so, and every failure here is
 * "no opinion" — never a reason to lock someone out.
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
  ownerId: string | null;
  isShared: boolean;
  lastSeen: string | null;
  lastIp: string | null;
}

/** Claim this request's device for the account behind it. Never throws. */
export async function claimRequestDevice(request: NextRequest, userId: string): Promise<DeviceOutcome | null> {
  try {
    const device = describeRequestDevice(request);
    if (!device.deviceId) return 'unknown';
    const { data, error } = await supabaseServer.rpc('device_claim', {
      p_user: userId,
      p_device: device.deviceId,
      p_ip: device.ip ?? null,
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

/** The device's record, for the admin screen. */
export async function getDeviceAccount(deviceId: string): Promise<DeviceAccount | null> {
  try {
    const { data, error } = await supabaseServer
      .from('device_registry')
      .select('device_id, owner_id, is_shared, last_seen, last_ip')
      .eq('device_id', deviceId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as Record<string, unknown>;
    return {
      deviceId: String(row.device_id),
      ownerId: (row.owner_id as string | null) ?? null,
      isShared: row.is_shared === true,
      lastSeen: (row.last_seen as string | null) ?? null,
      lastIp: (row.last_ip as string | null) ?? null,
    };
  } catch {
    return null;
  }
}
