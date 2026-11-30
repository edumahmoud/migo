import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import type { DBNotification, NotificationType } from '@/lib/types';
import { toast } from 'sonner';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
  link?: string | null;
}

interface NotificationState {
  notifications: Notification[];
  unreadCount: number;
  initialized: boolean;
  initializing: boolean;
  currentUserId: string | null;
  subscription: ReturnType<typeof supabase.channel> | null;
  refetchTimer: ReturnType<typeof setInterval> | null;

  // Actions
  initializeNotifications: (userId: string) => Promise<void>;
  refetchNotifications: () => Promise<void>;
  createNotification: (notification: {
    userId: string;
    type: NotificationType;
    title: string;
    message: string;
    link?: string;
  }) => Promise<void>;
  addNotification: (notification: Omit<Notification, 'id' | 'read' | 'createdAt'>) => void;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearNotification: (id: string) => void;
  clearAll: () => void;
  cleanup: (fullReset?: boolean) => void;
}

/** Convert a DBNotification (from Supabase) to the client-side Notification shape */
function dbToNotification(db: DBNotification): Notification {
  return {
    id: db.id,
    type: db.type,
    title: db.title,
    message: db.message,
    read: db.read,
    createdAt: db.created_at,
    link: db.link,
  };
}

// Polling intervals for notification fallback (milliseconds)
const NOTIFICATION_REFETCH_INTERVAL_INITIAL = 8000; // 8 seconds for the first minute
const NOTIFICATION_REFETCH_INTERVAL = 10000; // single poll cadence (10 s)

// ─── Global dedup structures (module-level, outside Zustand) ───
// These provide O(1) lookup and survive across Zustand set() calls,
// preventing race conditions where two set() callbacks read the same
// stale state and both add the same notification.

/**
 * Set of all notification IDs we've ever seen (both DB UUIDs and local notif-* IDs).
 * This is the PRIMARY dedup mechanism — simple and reliable.
 * Checked before adding any notification to prevent duplicates from:
 *   - Supabase Realtime delivering the same INSERT event twice (reconnection)
 *   - Realtime + polling race condition
 *   - Multiple components initializing notifications simultaneously
 */
const seenNotificationIds = new Set<string>();

/**
 * Set of notification IDs currently pending deletion from the DB.
 * Used to prevent polling from re-adding notifications that were optimistically
 * removed from the store but whose DB DELETE hasn't completed yet.
 * Entries are automatically removed after 10 seconds (safety net).
 */
const pendingDeletionIds = new Map<string, number>(); // id → timestamp

/** Mark a notification ID as pending deletion */
function markPendingDeletion(id: string): void {
  pendingDeletionIds.set(id, Date.now());
}

/** Check if a notification ID is pending deletion */
function isPendingDeletion(id: string): boolean {
  const ts = pendingDeletionIds.get(id);
  if (!ts) return false;
  // Auto-expire after 10 seconds
  if (Date.now() - ts > 10000) {
    pendingDeletionIds.delete(id);
    return false;
  }
  return true;
}

/** Prune expired pending deletion entries */
function prunePendingDeletions(): void {
  const now = Date.now();
  for (const [id, ts] of pendingDeletionIds) {
    if (now - ts > 10000) pendingDeletionIds.delete(id);
  }
}

/** IDs just marked read here: a poll that was already in flight must not flip them back to unread. */
const recentlyRead = new Map<string, number>();
function markRecentlyRead(id: string): void { recentlyRead.set(id, Date.now()); }
function wasRecentlyRead(id: string): boolean {
  const ts = recentlyRead.get(id);
  if (!ts) return false;
  if (Date.now() - ts > 30000) { recentlyRead.delete(id); return false; }
  return true;
}

/** Content keys just read/deleted here (twins included): a poll already in flight must not bring them back. */
const recentlyDeletedKeys = new Map<string, { at: number; created: number }[]>();
const recentlyReadKeys = new Map<string, { at: number; created: number }[]>();
function rememberKey(map: Map<string, { at: number; created: number }[]>, n: { type: any; title: string; message: string; link?: string | null; createdAt: string }): void {
  const k = [n.type, n.title, n.message, n.link ?? ''].join('\u0001');
  const arr = (map.get(k) ?? []).filter((e) => Date.now() - e.at < 30000);
  arr.push({ at: Date.now(), created: new Date(n.createdAt).getTime() });
  map.set(k, arr);
}
function matchesKey(map: Map<string, { at: number; created: number }[]>, n: { type: any; title: string; message: string; link?: string | null; createdAt: string }): boolean {
  const k = [n.type, n.title, n.message, n.link ?? ''].join('\u0001');
  const arr = map.get(k);
  if (!arr) return false;
  const t = new Date(n.createdAt).getTime();
  return arr.some((e) => Date.now() - e.at < 30000 && Math.abs(e.created - t) < 120000);
}

/** Same notification written twice (different ids): same type, title, message and link. */
function contentKey(n: Notification): string {
  return [n.type, n.title, n.message, n.link ?? ''].join('\u0001');
}
/** Collapse identical notifications created within 2 minutes of each other (keeps the newest). */
function collapseTwins(list: Notification[]): Notification[] {
  const out: Notification[] = [];
  const lastAt = new Map<string, number>();
  for (const n of list) {
    const k = contentKey(n);
    const t = new Date(n.createdAt).getTime();
    const prev = lastAt.get(k);
    if (prev !== undefined && Math.abs(prev - t) < 120000) continue;
    lastAt.set(k, t);
    out.push(n);
  }
  return out;
}
/** Ids of every stored notification that is a twin of this one (including itself). */
function twinIdsOf(list: Notification[], id: string): string[] {
  const me = list.find((n) => n.id === id);
  if (!me) return [id];
  const k = contentKey(me);
  const t = new Date(me.createdAt).getTime();
  return list.filter((n) => n.id === id || (contentKey(n) === k && Math.abs(new Date(n.createdAt).getTime() - t) < 120000)).map((n) => n.id);
}

/** DB side of "twins": identical rows created within 2 minutes of this one (a hidden duplicate must not pop up after read/delete). */
function twinFilter(q: any, n: Notification, userId: string | null) {
  const t = new Date(n.createdAt).getTime();
  let r = q.eq('type', n.type).eq('title', n.title).eq('message', n.message)
    .gte('created_at', new Date(t - 120000).toISOString()).lte('created_at', new Date(t + 120000).toISOString());
  if (userId) r = r.eq('user_id', userId);
  return r;
}

/** Reset all global dedup structures (called on cleanup / sign-out) */
function resetDedupStructures(): void {
  seenNotificationIds.clear();
}

// ─── localStorage-backed deletion tracking ───
// When a user deletes notifications and the DB DELETE fails silently (e.g. RLS errors),
// the notifications would reappear on page reload. This localStorage set tracks
// deleted IDs across page reloads so they can be filtered out during fetch.
const DELETED_IDS_STORAGE_KEY = 'attendo_deleted_notif_ids';
const DELETED_IDS_MAX_AGE = 24 * 60 * 60 * 1000; // 24 hours

interface DeletedIdEntry {
  id: string;
  deletedAt: number;
}

function getDeletedIdsFromStorage(): Set<string> {
  try {
    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY);
    if (!raw) return new Set();
    const entries: DeletedIdEntry[] = JSON.parse(raw);
    const now = Date.now();
    // Filter out expired entries and return as Set
    const valid = entries.filter(e => now - e.deletedAt < DELETED_IDS_MAX_AGE);
    // Save cleaned version back
    localStorage.setItem(DELETED_IDS_STORAGE_KEY, JSON.stringify(valid));
    return new Set(valid.map(e => e.id));
  } catch {
    return new Set();
  }
}

function addDeletedIdToStorage(id: string): void {
  try {
    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY);
    const entries: DeletedIdEntry[] = raw ? JSON.parse(raw) : [];
    entries.push({ id, deletedAt: Date.now() });
    // Keep only last 200 entries
    if (entries.length > 200) entries.splice(0, entries.length - 200);
    localStorage.setItem(DELETED_IDS_STORAGE_KEY, JSON.stringify(entries));
  } catch { /* localStorage may be unavailable */ }
}

function addDeletedIdsToStorage(ids: string[]): void {
  try {
    const raw = localStorage.getItem(DELETED_IDS_STORAGE_KEY);
    const entries: DeletedIdEntry[] = raw ? JSON.parse(raw) : [];
    const now = Date.now();
    for (const id of ids) {
      entries.push({ id, deletedAt: now });
    }
    // Keep only last 200 entries
    if (entries.length > 200) entries.splice(0, entries.length - 200);
    localStorage.setItem(DELETED_IDS_STORAGE_KEY, JSON.stringify(entries));
  } catch { /* localStorage may be unavailable */ }
}

/** Check if a Supabase error is caused by RLS infinite recursion (42P17) */
function isRLSRecursionError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42P17' || /infinite recursion/i.test(error.message ?? '');
}

// ─── Notification sound / haptic feedback ───
/**
 * Play a short notification sound and vibrate the device when a new
 * notification arrives. Uses the Web Audio API to generate a distinct
 * three-tone chime without requiring an external audio file.
 * Also attempts an HTML5 Audio fallback for more reliable mobile playback.
 */
let audioContext: AudioContext | null = null;

export function playNotificationFeedback(): void {
  // Vibrate on supported devices (mobile)
  try {
    if (navigator.vibrate) {
      navigator.vibrate([150, 80, 150]);
    }
  } catch { /* vibration not supported */ }

  // ─── Attempt 1: HTML5 Audio with data URI (more reliable on mobile) ───
  // Some mobile browsers (especially iOS Safari) only allow audio playback
  // via the Audio element, not Web Audio API, and only after user interaction.
  // We try this first because it's more likely to work on mobile.
  try {
    // Generate a short WAV file as a data URI for a noticeable beep
    // This is a simple PCM sine wave beep: 800Hz, 200ms, mono, 8000 sample rate
    const sampleRate = 8000;
    const duration = 0.25;
    const numSamples = Math.floor(sampleRate * duration);
    const frequency = 800;
    // Create WAV buffer
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    // WAV header
    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true); // chunk size
    view.setUint16(20, 1, true);  // PCM
    view.setUint16(22, 1, true);  // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // byte rate
    view.setUint16(32, 2, true);  // block align
    view.setUint16(34, 16, true); // bits per sample
    writeString(36, 'data');
    view.setUint32(40, numSamples * 2, true);
    // Generate sine wave samples with fade-out
    for (let i = 0; i < numSamples; i++) {
      const t = i / sampleRate;
      const fadeOut = 1 - (t / duration); // linear fade out
      const sample = Math.sin(2 * Math.PI * frequency * t) * 0.6 * fadeOut;
      view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, sample * 32767)), true);
    }
    const blob = new Blob([buffer], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.volume = 0.8;
    const playPromise = audio.play();
    if (playPromise) {
      playPromise.catch(() => { /* autoplay blocked, will try Web Audio */ }).finally(() => {
        // Clean up the object URL after a delay
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    }
  } catch { /* Audio element not supported, try Web Audio fallback */ }

  // ─── Attempt 2: Web Audio API three-tone chime ───
  // Play a more noticeable three-tone ascending chime with higher gain
  try {
    if (!audioContext) {
      audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    const ctx = audioContext;
    if (ctx.state === 'suspended') {
      ctx.resume();
    }

    const now = ctx.currentTime;

    // First tone — 880Hz, louder
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, now);
    gain1.gain.setValueAtTime(0.35, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.2);

    // Second tone — 1320Hz, higher pitch, delayed
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1320, now + 0.12);
    gain2.gain.setValueAtTime(0.001, now);
    gain2.gain.setValueAtTime(0.30, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.12);
    osc2.stop(now + 0.35);

    // Third tone — 1760Hz, highest pitch, more delayed — more distinct
    const osc3 = ctx.createOscillator();
    const gain3 = ctx.createGain();
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(1760, now + 0.25);
    gain3.gain.setValueAtTime(0.001, now);
    gain3.gain.setValueAtTime(0.25, now + 0.25);
    gain3.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    osc3.connect(gain3);
    gain3.connect(ctx.destination);
    osc3.start(now + 0.25);
    osc3.stop(now + 0.55);
  } catch { /* audio not available, non-critical */ }
}

/**
 * Pure function: Merge DB notifications with local-only notifications.
 * DB data is the source of truth. Local-only notifications that have
 * a matching DB counterpart (by title+type+message) are replaced by the DB version.
 */
function mergeNotifications(
  dbNotifications: Notification[],
  localNotifications: Notification[]
): Notification[] {
  const dbIdSet = new Set(dbNotifications.map((n) => n.id));

  // Keep local-only notifications that don't have a DB counterpart yet
  const survivingLocal = localNotifications
    .filter((n) => n.id.startsWith('notif-') && !dbIdSet.has(n.id))
    .filter((n) => {
      // Suppress local-only notifications that match a DB notification by content
      return !dbNotifications.some(
        (dbN) => dbN.title === n.title && dbN.type === n.type && dbN.message === n.message
      );
    });

  // Deduplicate DB IDs within the new results (defensive)
  const uniqueDb: Notification[] = [];
  const seenInBatch = new Set<string>();
  for (const n of dbNotifications) {
    if (!seenInBatch.has(n.id)) {
      seenInBatch.add(n.id);
      uniqueDb.push(n);
    }
  }

  return collapseTwins([...uniqueDb, ...survivingLocal]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()))
    .slice(0, 100);
}

/**
 * Pure function: Compute unread count from a list of notifications.
 */
function computeUnreadCount(notifications: Notification[]): number {
  return notifications.filter((n) => !n.read).length;
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  initialized: false,
  initializing: false,
  currentUserId: null,
  subscription: null,
  refetchTimer: null,

  refetchNotifications: async () => {
    const userId = get().currentUserId;
    if (!userId) return;

    try {
      // Check if we have a valid session before querying
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session) return;

      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        if (!isRLSRecursionError(error)) {
          console.error('Failed to refetch notifications:', JSON.stringify({ message: error.message, code: error.code, details: error.details }, null, 2));
        }
        return;
      }

      const dbNotifications = (data || []).map(dbToNotification)
        .filter((n) => !matchesKey(recentlyDeletedKeys, n))
        .map((n) => (wasRecentlyRead(n.id) || matchesKey(recentlyReadKeys, n) ? { ...n, read: true } : n));

      // Prune expired pending deletions periodically
      prunePendingDeletions();

      // Load localStorage deleted IDs early — needed for both new-from-poll detection and filtering
      const localStorageDeletedIds = getDeletedIdsFromStorage();

      // ─── Detect truly NEW notifications (arrived since last refetch) ───
      // These are notifications whose IDs are NOT in seenNotificationIds yet.
      // We need to detect them BEFORE marking all DB IDs as seen, so we can
      // show toasts for notifications that arrived via polling (not Realtime).
      const newFromPoll: Notification[] = [];
      for (const n of dbNotifications) {
        if (!seenNotificationIds.has(n.id) && !isPendingDeletion(n.id) && !localStorageDeletedIds.has(n.id)) {
          newFromPoll.push(n);
        }
      }

      // Mark all DB notification IDs as seen (so Realtime duplicates are caught)
      for (const n of dbNotifications) {
        seenNotificationIds.add(n.id);
      }

      // Filter out notifications that are pending deletion
      // (optimistically removed from store but DB DELETE not yet completed)
      // Also filter out notifications whose IDs are in the localStorage deleted set
      const filteredDbNotifications = dbNotifications.filter(
        (n) => !isPendingDeletion(n.id) && !localStorageDeletedIds.has(n.id)
      );

      // Merge intelligently — DB data is the source of truth
      set((state) => {
        const merged = mergeNotifications(filteredDbNotifications, state.notifications);
        const unreadCount = computeUnreadCount(merged);
        return { notifications: merged, unreadCount };
      });

      // ─── Show toasts + feedback for notifications detected via polling ───
      // Only show toasts for notifications that are genuinely fresh (< 30s old).
      // This prevents duplicate toasts when Realtime already showed the notification,
      // and prevents re-showing old notifications on page refresh.
      const FRESH_THRESHOLD_MS = 30000; // 30 seconds
      const freshNewFromPoll = newFromPoll.filter(n => {
        const created = new Date(n.createdAt).getTime();
        return Date.now() - created < FRESH_THRESHOLD_MS;
      });

      if (freshNewFromPoll.length > 0) {
        // Play notification sound/haptic
        playNotificationFeedback();

        // No toast: the notification already shows in the bell and as a phone notification.
      }
    } catch (err) {
      // Silently ignore refetch errors - they're non-critical and the polling will retry
    }
  },

  initializeNotifications: async (userId: string) => {
    // Prevent duplicate initialization for the same user
    if (get().initialized && get().currentUserId === userId) return;
    // A different user is signing in on this page (no full sign-out in between):
    // drop the previous user's notifications, subscription and timers first, so
    // nothing from the old account (e.g. a teacher's) is ever shown to the new one.
    {
      const prev = get().currentUserId;
      if (prev && prev !== userId) {
        get().cleanup(true);
      }
    }
    // Prevent concurrent initialization (race condition guard)
    if (get().initializing) return;

    // Mark as initializing to block concurrent calls
    set({ initializing: true });

    try {
    // Early RLS recursion check — try a lightweight query first
    // If it fails, still set up polling as a fallback (don't just give up)
    let rlsBlocked = false;
    try {
      const { error } = await supabase
        .from('notifications')
        .select('id')
        .limit(1);
      if (isRLSRecursionError(error)) {
        console.warn('Notification store: RLS recursion detected, Realtime will be skipped');
        rlsBlocked = true;
      }
    } catch {
      // Probe failed — still try to set up the store, just skip Realtime
      console.warn('Notification store: probe query failed, will try polling only');
      rlsBlocked = true;
    }

    // Clean up any existing subscription first (partial reset — keep data and dedup structures
    // to prevent race conditions where Realtime re-delivers events after cleanup)
    get().cleanup(false);
    // cleanup(false) resets flags; keep the guard held until this init finishes,
    // otherwise the bell/section effects see initialized=false and start a second init.
    set({ initializing: true, initialized: true, currentUserId: userId });

    // ─── Use a STABLE channel name per user (no timestamp) ───
    // This ensures we always have exactly one channel per user, and cleanup
    // can reliably find and remove it. Previously, timestamped channel names
    // could leave orphaned channels that consumed resources without delivering events.
    const channelName = `notifications:${userId}`;

    // Remove any lingering channels for this user (including old timestamped ones)
    const allChannels = supabase.getChannels();
    for (const ch of allChannels) {
      // Match both stable name and old timestamped format
      if (
        ch.topic === channelName ||
        ch.topic === `realtime:${channelName}` ||
        ch.topic.startsWith(`realtime:notifications:${userId}:`) ||
        ch.topic.startsWith(`notifications:${userId}:`)
      ) {
        supabase.removeChannel(ch);
      }
    }

    try {
      // 1. Fetch all notifications from DB for this user
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(100);

      if (error) {
        if (isRLSRecursionError(error)) {
          console.warn('Notification store: RLS recursion on fetch, degrading gracefully');
        } else {
          console.error('Failed to fetch notifications:', JSON.stringify({ message: error.message, code: error.code, details: error.details }, null, 2));
        }
        // Still set initialized so we don't keep retrying on every render
        set({ initialized: true, initializing: false, currentUserId: userId });
        return;
      }

      // 2. Replace the store's notifications array with DB data
      // Filter out notifications whose IDs are in the localStorage deleted set
      const localStorageDeletedIds = getDeletedIdsFromStorage();
      const notifications = mergeNotifications(
        (data || []).map(dbToNotification)
          .filter((n) => !localStorageDeletedIds.has(n.id) && !isPendingDeletion(n.id) && !matchesKey(recentlyDeletedKeys, n))
          .map((n) => (wasRecentlyRead(n.id) || matchesKey(recentlyReadKeys, n) ? { ...n, read: true } : n)),
        get().notifications
      );
      const unreadCount = notifications.filter((n) => !n.read).length;

      // Populate global dedup structures with initial data
      for (const n of notifications) {
        seenNotificationIds.add(n.id);
      }

      // 3. Set up real-time subscription for INSERT events (skip if RLS blocked)
      // Build the channel with all handlers BEFORE subscribing
      const channel = rlsBlocked ? null : supabase
        .channel(channelName)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            const newNotif = dbToNotification(payload.new as DBNotification);

            // ─── Primary dedup: check seen IDs set ───
            // This prevents Supabase Realtime duplicate events (e.g., during reconnection)
            // and also catches race conditions with polling.
            if (seenNotificationIds.has(newNotif.id)) {
              return;
            }

            // Mark as seen immediately to prevent any concurrent handler from adding it
            seenNotificationIds.add(newNotif.id);

            set((state) => {
              // Double-check by ID (in case another set() added it between our seenIds check and here)
              if (state.notifications.some((n) => n.id === newNotif.id)) {
                return state;
              }

              // Identical notification (different id) created moments ago: do not show it twice.
              const nt = new Date(newNotif.createdAt).getTime();
              if (state.notifications.some((n) => contentKey(n) === contentKey(newNotif) && Math.abs(new Date(n.createdAt).getTime() - nt) < 120000)) {
                return state;
              }

              // Check if a local-only notification with matching content already exists
              // (added by addNotification before the Realtime event arrived)
              // Replace it with the DB version (which is authoritative)
              const localOnlyMatch = state.notifications.find(
                (n) =>
                  n.id.startsWith('notif-') &&
                  n.title === newNotif.title &&
                  n.type === newNotif.type &&
                  n.message === newNotif.message
              );

              if (localOnlyMatch) {
                // Replace the local-only duplicate with the DB version
                const filtered = state.notifications.filter((n) => n.id !== localOnlyMatch.id);
                return {
                  notifications: [newNotif, ...filtered].slice(0, 100),
                  unreadCount: state.unreadCount, // Local was already counted
                };
              }

              return {
                notifications: [newNotif, ...state.notifications].slice(0, 100),
                unreadCount: state.unreadCount + (newNotif.read ? 0 : 1),
              };
            });

            // ─── Sound/haptic feedback only. No toast: the bell and the phone notification already show it. ───
            if (!newNotif.read) {
              playNotificationFeedback();
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            const updated = dbToNotification(payload.new as DBNotification);
            // Mark as seen in case we get an INSERT after an UPDATE
            const wasSeen = seenNotificationIds.has(updated.id);
            seenNotificationIds.add(updated.id);
            set((state) => {
              const existed = state.notifications.find((n) => n.id === updated.id);
              if (!existed) {
                // Not in the store: it was deleted here (or is a twin). Never bring it back from an UPDATE echo.
                if (wasSeen || isPendingDeletion(updated.id) || getDeletedIdsFromStorage().has(updated.id)) return state;
                return {
                  notifications: [updated, ...state.notifications].slice(0, 100),
                  unreadCount: state.unreadCount + (updated.read ? 0 : 1),
                };
              }
              const prevUnread = existed.read ? 0 : 1;
              const newUnread = updated.read ? 0 : 1;
              return {
                notifications: state.notifications.map((n) =>
                  n.id === updated.id ? updated : n
                ),
                unreadCount: Math.max(0, state.unreadCount - prevUnread + newUnread),
              };
            });
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'DELETE',
            schema: 'public',
            table: 'notifications',
            filter: `user_id=eq.${userId}`,
          },
          (payload) => {
            const deletedId = (payload.old as { id: string })?.id;
            if (!deletedId) return;
            // Keep in seenNotificationIds to prevent re-adding
            set((state) => {
              const notif = state.notifications.find((n) => n.id === deletedId);
              return {
                notifications: state.notifications.filter((n) => n.id !== deletedId),
                unreadCount: Math.max(0, state.unreadCount - (notif && !notif.read ? 1 : 0)),
              };
            });
          }
        )
        .subscribe((status, err) => {
          // ─── Reconnection logic ───
          // If the subscription drops or errors, the polling fallback will keep
          // notifications flowing. But we log the status for debugging.
          if (status === 'SUBSCRIBED') {
            console.log(`[notifications] Realtime subscription active for user ${userId}`);
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.warn(`[notifications] Realtime subscription issue (${status}) for user ${userId} — polling fallback active`, err);
            // Attempt to re-subscribe after a delay
            setTimeout(() => {
              const currentSub = get().subscription;
              if (currentSub) {
                console.log(`[notifications] Attempting to re-subscribe for user ${userId}`);
                try {
                  currentSub.unsubscribe();
                  setTimeout(() => {
                    try {
                      currentSub.subscribe();
                    } catch {
                      console.warn(`[notifications] Re-subscribe failed for user ${userId}`);
                    }
                  }, 2000);
                } catch {
                  console.warn(`[notifications] Unsubscribe before re-subscribe failed for user ${userId}`);
                }
              }
            }, 5000);
          } else if (status === 'CLOSED') {
            console.log(`[notifications] Realtime channel closed for user ${userId}`);
            // Try to re-subscribe after a delay if the channel was unexpectedly closed
            if (get().currentUserId === userId) {
              setTimeout(() => {
                const currentSub = get().subscription;
                if (currentSub && get().currentUserId === userId) {
                  console.log(`[notifications] Attempting to re-subscribe after close for user ${userId}`);
                  try {
                    currentSub.subscribe();
                  } catch {
                    console.warn(`[notifications] Re-subscribe after close failed for user ${userId}`);
                  }
                }
              }, 3000);
            }
          }
        });

      // 4. Set up polling fallback for when real-time subscription doesn't deliver
      // Use a faster interval (8s) for the first minute, then switch to 15s
      const refetchTimer = setInterval(() => {
        get().refetchNotifications();
      }, NOTIFICATION_REFETCH_INTERVAL);

      // 5. Immediately fetch to catch any notifications that arrived before the subscription was active
      get().refetchNotifications();

      set({
        notifications,
        unreadCount,
        initialized: true,
        initializing: false,
        currentUserId: userId,
        subscription: channel,
        refetchTimer,
      });
    } catch (err) {
      console.error('Failed to initialize notifications:', err);
      set({ initialized: true, initializing: false, currentUserId: userId });
    }
    // Safety net: ensure `initializing` is always reset, even if an unexpected
    // error occurs between the two try blocks or in any early return path.
  } finally {
    if (get().initializing) {
      set({ initializing: false });
    }
  }
  },

  createNotification: async (notification) => {
    try {
      // Insert into DB - real-time subscription will add it to the store
      const { data, error } = await supabase.from('notifications').insert({
        user_id: notification.userId,
        type: notification.type,
        title: notification.title,
        message: notification.message,
        link: notification.link || null,
      }).select('id')
      .single();

      if (error) {
        if (isRLSRecursionError(error)) {
          console.warn('Notification store: RLS recursion on insert, adding locally');
        } else {
          console.error('Failed to create notification in DB:', error);
        }
        // Fallback: add to store directly (client-side only)
        get().addNotification(notification);
      } else if (data?.id) {
        // Mark the DB-generated ID as seen so Realtime echo is deduped
        seenNotificationIds.add(data.id);
      }
      // If successful, the real-time subscription or polling will handle adding it
    } catch (err) {
      console.warn('Notification store: create failed, adding locally');
      // Fallback: add to store directly (client-side only)
      get().addNotification(notification);
    }
  },

  addNotification: (notification) => {
    const newNotification: Notification = {
      ...notification,
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      read: false,
      createdAt: new Date().toISOString(),
    };

    // ─── Dedup: check seenNotificationIds (primary mechanism) ───
    // Check if an identical notification (same title+type+message) already exists in the store
    // This catches the case where addNotification is called as a fallback but the
    // notification was already added via Realtime or polling.
    const currentNotifications = get().notifications;
    const isDuplicate = currentNotifications.some(
      (n) => n.title === notification.title && n.type === notification.type && n.message === notification.message
    );
    if (isDuplicate) {
      return;
    }

    // Mark as seen
    seenNotificationIds.add(newNotification.id);

    set((state) => {
      // Double-check by content within the set callback (catches race conditions)
      const exists = state.notifications.some(
        (n) => n.title === notification.title && n.type === notification.type && n.message === notification.message
      );
      if (exists) return state;

      return {
        notifications: [newNotification, ...state.notifications].slice(0, 100),
        unreadCount: state.unreadCount + 1,
      };
    });
  },

  markAsRead: (id) => {
    const state = get();
    const notif = state.notifications.find((n) => n.id === id);

    markRecentlyRead(id);
    if (notif) rememberKey(recentlyReadKeys, notif);
    if (notif && !notif.id.startsWith('notif-') && state.currentUserId) {
      void twinFilter(supabase.from('notifications').update({ read: true }), notif, state.currentUserId).then(() => {});
    }

    // Update in store immediately
    set((s) => ({
      notifications: s.notifications.map((n) =>
        n.id === id ? { ...n, read: true } : n
      ),
      unreadCount: Math.max(0, s.unreadCount - (s.notifications.find((n) => n.id === id && !n.read) ? 1 : 0)),
    }));

    // Update in DB (only for DB-persisted notifications, not client-only ones)
    if (notif && !notif.id.startsWith('notif-')) {
      supabase
        .from('notifications')
        .update({ read: true })
        .eq('id', id)
        .then(({ error }) => {
          if (error) {
            if (isRLSRecursionError(error)) console.warn('Notification store: RLS recursion on markAsRead');
            else console.error('Failed to mark notification as read in DB:', error);
          }
        });
    }
  },

  markAllAsRead: () => {
    const state = get();
    const dbNotifIds = state.notifications.filter((n) => !n.read && !n.id.startsWith('notif-')).map((n) => n.id);

    for (const n of state.notifications) { markRecentlyRead(n.id); rememberKey(recentlyReadKeys, n); }
    // Update in store immediately
    set((s) => ({
      notifications: s.notifications.map((n) => ({ ...n, read: true })),
      unreadCount: 0,
    }));

    // Update all in DB
    if (dbNotifIds.length > 0 && state.currentUserId) {
      supabase
        .from('notifications')
        .update({ read: true })
        .eq('read', false)
        .eq('user_id', state.currentUserId)
        .then(({ error }) => {
          if (error) {
            if (isRLSRecursionError(error)) console.warn('Notification store: RLS recursion on markAllAsRead');
            else console.error('Failed to mark all notifications as read in DB:', error);
          }
        });
    }
  },

  clearNotification: (id) => {
    const state = get();
    const notif = state.notifications.find((n) => n.id === id);

    // Mark as pending deletion to prevent polling from re-adding it
    markPendingDeletion(id);
    if (notif) rememberKey(recentlyDeletedKeys, notif);

    // Track in localStorage so if DB DELETE fails, the ID won't reappear on reload
    addDeletedIdToStorage(id);

    // IMPORTANT: Do NOT remove from seenNotificationIds!
    // Keeping the ID in seenNotificationIds prevents refetchNotifications()
    // from re-adding this notification if the DB DELETE is still pending or failed.

    // Remove from store immediately
    set((s) => ({
      notifications: s.notifications.filter((n) => n.id !== id),
      unreadCount: Math.max(0, s.unreadCount - (notif && !notif.read ? 1 : 0)),
    }));

    // Delete from DB (only for DB-persisted notifications)
    if (notif && !notif.id.startsWith('notif-')) {
      if (state.currentUserId) {
        void twinFilter(supabase.from('notifications').delete(), notif, state.currentUserId).then(() => {});
      }
      supabase
        .from('notifications')
        .delete()
        .eq('id', id)
        .then(({ error }) => {
          // Always remove from pending deletion set after DB operation completes
          pendingDeletionIds.delete(id);
          if (error) {
            if (isRLSRecursionError(error)) console.warn('Notification store: RLS recursion on clearNotification');
            else console.error('Failed to delete notification from DB:', error);
          }
        });
    } else {
      // Local-only notification, just remove from pending set
      pendingDeletionIds.delete(id);
    }
  },

  clearAll: () => {
    const state = get();

    // Mark all current notification IDs as pending deletion
    for (const n of state.notifications) {
      markPendingDeletion(n.id);
      rememberKey(recentlyDeletedKeys, n);
    }

    // Track all IDs in localStorage so if DB DELETE fails, they won't reappear on reload
    const allIds = state.notifications.map((n) => n.id);
    if (allIds.length > 0) {
      addDeletedIdsToStorage(allIds);
    }

    // IMPORTANT: Do NOT call resetDedupStructures() here!
    // Keeping the dedup structures populated prevents refetch from re-adding
    // deleted notifications before the DB DELETE completes.

    // Clear store immediately
    set({ notifications: [], unreadCount: 0 });

    // Delete all from DB
    if (state.currentUserId) {
      supabase
        .from('notifications')
        .delete()
        .eq('user_id', state.currentUserId)
        .then(({ error }) => {
          // Clear pending deletion set after DB operation completes
          pendingDeletionIds.clear();
          if (error) {
            if (isRLSRecursionError(error)) console.warn('Notification store: RLS recursion on clearAll');
            else console.error('Failed to clear all notifications from DB:', error);
          } else {
            // DB DELETE succeeded — now safe to clear dedup structures
            resetDedupStructures();
          }
        });
    } else {
      pendingDeletionIds.clear();
    }
  },

  cleanup: (fullReset = true) => {
    const { subscription, refetchTimer, currentUserId } = get();
    if (subscription) {
      subscription.unsubscribe();
      supabase.removeChannel(subscription);
    }
    // Clear the polling timer
    if (refetchTimer) {
      clearInterval(refetchTimer);
    }
    // Also remove any notification channels that might be lingering
    // (including old timestamped channels)
    const notificationChannels = supabase.getChannels().filter((ch) => {
      if (!currentUserId) return ch.topic.includes('notifications:');
      // Match stable name, old timestamped names, and Supabase's internal "realtime:" prefix
      return (
        ch.topic === `notifications:${currentUserId}` ||
        ch.topic === `realtime:notifications:${currentUserId}` ||
        ch.topic.includes(`notifications:${currentUserId}:`)
      );
    });
    notificationChannels.forEach((ch) => supabase.removeChannel(ch));

    // Full reset (sign-out): clear everything including dedup structures and notifications.
    // Partial reset (reinitialize): only clean up subscription/timer, keep data and dedup
    // to prevent duplicate notifications from race conditions between cleanup and re-subscribe.
    if (fullReset) {
      // Reset global dedup structures
      resetDedupStructures();
      pendingDeletionIds.clear();

      set({
        notifications: [],
        unreadCount: 0,
        subscription: null,
        refetchTimer: null,
        initialized: false,
        initializing: false,
        currentUserId: null,
      });
    } else {
      // Partial cleanup: only reset subscription/timer state, keep notifications and dedup
      set({
        subscription: null,
        refetchTimer: null,
        initialized: false,
        initializing: false,
      });
    }
  },
}));
