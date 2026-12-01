/**
 * AttenDo — Consolidated Notification Service
 *
 * Single source of truth for sending notifications.
 * Every call atomically:
 *   1. Inserts the notification into the `notifications` table (via Supabase service role — bypasses RLS)
 *   2. Sends a push notification to every registered push subscription for that user
 *   3. Cleans up expired push subscriptions (410 / 404)
 *
 * ALL routes must use this module instead of copy-pasting their own notifyUser / notifyUsers.
 */

import { supabaseServer } from '@/lib/supabase-server';
import { sendPushNotification, type PushSubscriptionLike } from '@/lib/web-push';
import type { NotificationType } from '@/lib/types';

// ─── Push delivery ────────────────────────────────────────────────

interface PushSubRow {
  endpoint: string;
  p256dh: string;
  auth_key: string;
}

/**
 * Send a push notification to a single user.
 * Fetches their push subscriptions from DB, sends to all, and cleans up expired ones.
 */
async function pushToUser(
  userId: string,
  title: string,
  message: string,
  url?: string,
  type?: string,
): Promise<void> {
  try {
    const { data: subs } = await supabaseServer
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth_key')
      .eq('user_id', userId);

    if (!subs || subs.length === 0) return;

    // Generate a unique ID for this push notification so the SW can use it for the tag
    const notifId = `${type || 'system'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = { title, message, url: url || '/', type, id: notifId };
    const expiredEndpoints: string[] = [];

    // Parallel delivery with concurrency limit
    const CONCURRENT_PUSH_LIMIT = 10;
    const subList = subs as PushSubRow[];
    for (let i = 0; i < subList.length; i += CONCURRENT_PUSH_LIMIT) {
      const batch = subList.slice(i, i + CONCURRENT_PUSH_LIMIT);
      const results = await Promise.allSettled(
        batch.map(async (sub) => {
          const subscription: PushSubscriptionLike = {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth_key },
          };
          const result = await sendPushNotification(subscription, payload);
          return { endpoint: sub.endpoint, ...result };
        })
      );
      for (const result of results) {
        if (result.status === 'fulfilled') {
          const { endpoint, success, expired } = result.value;
          if (!success && expired) {
            expiredEndpoints.push(endpoint);
          }
        }
      }
    }

    // Clean up expired subscriptions
    if (expiredEndpoints.length > 0) {
      for (const endpoint of expiredEndpoints) {
        await supabaseServer
          .from('push_subscriptions')
          .delete()
          .eq('endpoint', endpoint);
      }
      console.log(`[notify] Cleaned up ${expiredEndpoints.length} expired push subscription(s) for user ${userId}`);
    }
  } catch (err) {
    console.error('[notify] pushToUser failed:', err);
  }
}

/**
 * Send push notifications to multiple users.
 */
export async function pushToUsers(
  userIds: string[],
  title: string,
  message: string,
  url?: string,
  type?: string,
): Promise<void> {
  if (userIds.length === 0) return;

  try {
    const { data: subs } = await supabaseServer
      .from('push_subscriptions')
      .select('user_id, endpoint, p256dh, auth_key')
      .in('user_id', userIds);

    if (!subs || subs.length === 0) return;

    // Generate a unique ID for this push notification so the SW can use it for the tag
    const notifId = `${type || 'system'}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = { title, message, url: url || '/', type, id: notifId };
    const expiredEndpoints: string[] = [];

    // Parallel delivery with concurrency limit
    const CONCURRENT_PUSH_LIMIT = 10;
    const subList = subs as (PushSubRow & { user_id: string })[];
    for (let i = 0; i < subList.length; i += CONCURRENT_PUSH_LIMIT) {
      const batch = subList.slice(i, i + CONCURRENT_PUSH_LIMIT);
      const results = await Promise.allSettled(
        batch.map(async (sub) => {
          const subscription: PushSubscriptionLike = {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth_key },
          };
          const result = await sendPushNotification(subscription, payload);
          return { endpoint: sub.endpoint, ...result };
        })
      );
      for (const result of results) {
        if (result.status === 'fulfilled') {
          const { endpoint, success, expired } = result.value;
          if (!success && expired) {
            expiredEndpoints.push(endpoint);
          }
        }
      }
    }

    // Clean up expired subscriptions
    if (expiredEndpoints.length > 0) {
      for (const endpoint of expiredEndpoints) {
        await supabaseServer
          .from('push_subscriptions')
          .delete()
          .eq('endpoint', endpoint);
      }
      console.log(`[notify] Cleaned up ${expiredEndpoints.length} expired push subscription(s)`);
    }
  } catch (err) {
    console.error('[notify] pushToUsers failed:', err);
  }
}

// ─── DB + Push atomic operations ───────────────────────────────────

/**
 * Send a notification to a single user:
 *  1. Insert into `notifications` table (service role, bypasses RLS)
 *  2. Send push notification to all their registered devices
 *
 * Push is non-blocking — if it fails, the in-app notification is still delivered
 * via Supabase Realtime.
 */
export async function notifyUser(
  userId: string,
  type: NotificationType | string,
  title: string,
  message: string,
  link?: string,
): Promise<void> {
  try {
    // ── Dedup: Check for existing notification with same user+type+content within 5 minutes ──
    // This prevents duplicate notifications from concurrent API calls or race conditions
    // Previously only deduped when link was provided; now dedupes even when link is null
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();

    if (link) {
      // P2-21 FIX: Link-based dedup now also checks message content hash.
      // Previously only checked user+type+link within 5 min — which meant
      // two different assignments in the same subject within 5 minutes
      // would silently drop the second notification. Now we also fetch
      // the message and only skip if the EXACT same message was sent.
      const { data: existing } = await supabaseServer
        .from('notifications')
        .select('id, message')
        .eq('user_id', userId)
        .eq('type', type)
        .eq('link', link)
        .gte('created_at', fiveMinutesAgo)
        .limit(10);

      if (existing && existing.length > 0) {
        // Only skip if the EXACT same message content exists (true duplicate)
        const isTrueDuplicate = existing.some((n: { message: string }) => n.message === message);
        if (isTrueDuplicate) {
          console.log(`[notify] Dedup (link+content): skipping true duplicate for user ${userId}, type=${type}, link=${link}`);
          return;
        }
      }
    } else {
      // Content-based dedup (for notifications without link) — checks user+type+title+message
      const { data: existing } = await supabaseServer
        .from('notifications')
        .select('id, title, message, type')
        .eq('user_id', userId)
        .eq('type', type)
        .gte('created_at', fiveMinutesAgo)
        .limit(50); // Check recent notifications of same type

      if (existing && existing.length > 0) {
        const isDuplicate = existing.some((n: { title: string; message: string; type: string }) =>
          n.title === title && n.message === message
        );
        if (isDuplicate) {
          console.log(`[notify] Dedup (content): skipping duplicate notification for user ${userId}, type=${type}, title=${title.substring(0, 50)}`);
          return;
        }
      }
    }

    const { error } = await supabaseServer.from('notifications').insert({
      user_id: userId,
      type,
      title,
      message,
      link: link || null,
    });

    if (error) {
      console.error('[notify] DB insert failed:', error.message, error.details);
      alertNotifyFailure('insert');
      return;
    }

    // DB insert succeeded — also send push (non-blocking)
    console.log(`[notify] DB insert succeeded for user ${userId}, type=${type}. Sending push...`);
    // Web push + Android push for normal rows are sent by /api/push/dispatch (DB trigger). Announcement rows skip the trigger.
    if (!(link && link.startsWith('announcement:'))) return;
    pushToUser(userId, title, message, link, type).then(() => {
      console.log(`[notify] Push delivery completed for user ${userId}, type=${type}`);
    }).catch((err) => {
      // Push delivery failure is non-critical — in-app notification is already in DB
      // and will be delivered via Supabase Realtime. Log at warn level for monitoring.
      console.warn(`[notify] Push delivery failed for user ${userId}, type=${type}:`, err?.message || err);
    });
  } catch (err) {
    console.error('[notify] notifyUser exception:', err);
  }
}

/** Owner alert for notification delivery failures (throttled 1/hour per kind; dynamic import avoids a cycle). */
function alertNotifyFailure(kind: string): void {
  if (process.env.NODE_ENV === 'test') return;
  void import('@/lib/ops-alert')
    .then((m) => m.raiseOpsAlert('notification', `notification:${kind}`, `فشل إرسال الإشعارات (${kind})`))
    .catch(() => {});
}

/**
 * Send a notification to multiple users at once:
 *  1. Bulk-insert into `notifications` table (service role, bypasses RLS)
 *  2. Send push notifications to all registered devices for those users
 *
 * If bulk insert fails, falls back to inserting one-by-one.
 */
export async function notifyUsers(
  userIds: string[],
  type: NotificationType | string,
  title: string,
  message: string,
  link?: string,
): Promise<void> {
  if (userIds.length === 0) return;

  // Deduplicate user IDs
  const uniqueIds = [...new Set(userIds)];

  // If there's a link, check for existing notifications to avoid duplicates
  if (link) {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const { data: existing } = await supabaseServer
      .from('notifications')
      .select('user_id')
      .eq('type', type)
      .eq('link', link)
      .gte('created_at', fiveMinutesAgo)
      .in('user_id', uniqueIds);

    if (existing && existing.length > 0) {
      const existingUserIds = new Set(existing.map((n: { user_id: string }) => n.user_id));
      const newUserIds = uniqueIds.filter(id => !existingUserIds.has(id));
      if (newUserIds.length === 0) {
        console.log(`[notify] Dedup: skipping all duplicate notifications for type=${type}, link=${link}`);
        return;
      }
      // Only notify users who don't already have this notification
      uniqueIds.splice(0, uniqueIds.length, ...newUserIds);
    }
  }

  try {
    const rows = uniqueIds.map((userId) => ({
      user_id: userId,
      type,
      title,
      message,
      link: link || null,
    }));

    const { error } = await supabaseServer.from('notifications').insert(rows);

    if (error) {
      console.error('[notify] Bulk DB insert failed:', error.message, error.details);
      // Fallback: try inserting one by one
      for (const row of rows) {
        const { error: singleError } = await supabaseServer.from('notifications').insert(row);
        if (singleError) {
          console.error('[notify] Single insert also failed for user', row.user_id, ':', singleError.message);
          alertNotifyFailure('bulk-insert');
        } else {
          // Individual insert succeeded — push for this user
          if (link && link.startsWith('announcement:')) pushToUser(row.user_id, title, message, link, type).catch(() => {});
        }
      }
    } else {
      // Bulk insert succeeded — send push to all
      if (link && link.startsWith('announcement:')) pushToUsers(uniqueIds, title, message, link, type).catch(() => {});
    }
  } catch (err) {
    console.error('[notify] notifyUsers exception:', err);
  }
}

/**
 * Get all approved student IDs for a subject.
 * Utility used by multiple notification-sending routes.
 */
export async function getStudentIds(subjectId: string): Promise<string[]> {
  const { data, error } = await supabaseServer
    .from('subject_students')
    .select('student_id')
    .eq('subject_id', subjectId)
    .eq('status', 'approved');

  if (error) {
    console.error('[notify] Failed to fetch student IDs:', error.message);
    // Fallback: try without status filter (in case status column doesn't exist)
    const { data: fallbackData } = await supabaseServer
      .from('subject_students')
      .select('student_id')
      .eq('subject_id', subjectId);
    return (fallbackData || []).map((e: { student_id: string }) => e.student_id);
  }

  return (data || []).map((e: { student_id: string }) => e.student_id);
}

/**
 * Admin broadcast helper: insert one notification per user (no 5-minute link dedup, so two
 * different admin messages with the same link are never dropped), then web-push to their
 * subscriptions. The DB trigger sends the Android push for every inserted row.
 * Returns how many rows were inserted.
 */
export async function insertNotificationsAndPush(
  userIds: string[],
  type: NotificationType | string,
  title: string,
  message: string,
  link?: string,
): Promise<number> {
  const uniqueIds = [...new Set(userIds)];
  let inserted = 0;
  const CHUNK = 500;
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const chunk = uniqueIds.slice(i, i + CHUNK);
    const rows = chunk.map((user_id) => ({ user_id, type, title, message, link: link || null }));
    const { error } = await supabaseServer.from('notifications').insert(rows);
    if (error) {
      console.error('[notify] admin broadcast insert failed:', error.message);
      continue;
    }
    inserted += chunk.length;
    // Awaited: on serverless the function can be frozen right after the response, dropping web push.
    if (link && link.startsWith('announcement:')) await pushToUsers(chunk, title, message, link, type).catch(() => {});
  }
  return inserted;
}
