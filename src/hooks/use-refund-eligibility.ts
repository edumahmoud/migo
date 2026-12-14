'use client';

/**
 * Client side of the refund-request state for the student's course cards:
 * fetches /api/student/refund-eligibility once and files a request. The API
 * re-checks everything; this only decides what the card offers.
 */

import { useCallback, useEffect, useState } from 'react';
import { getCachedAuthHeaders } from '@/lib/client-auth';

export type RefundEligibilityState = 'can_request' | 'requested' | 'approved' | 'rejected' | 'refunded' | 'refund_pending' | 'refund_failed' | 'closed';

interface Entry { order_id: string; state: RefundEligibilityState }

export function useRefundEligibility(enabled = true) {
  const [map, setMap] = useState<Record<string, Entry>>({});
  const [windowHours, setWindowHours] = useState(48);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/student/refund-eligibility', { headers });
      const json = await res.json();
      if (!json.success) return;
      setMap((json.subjects ?? {}) as Record<string, Entry>);
      const w = Number(json.window_hours);
      if (Number.isFinite(w) && w >= 1) setWindowHours(w);
    } catch {
      // The cards fall back to "ترك المقرر".
    }
  }, []);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  const stateFor = (subjectId: string): RefundEligibilityState => map[subjectId]?.state ?? 'closed';

  const requestRefund = useCallback(async (subjectId: string): Promise<{ ok: boolean; error?: string }> => {
    const entry = map[subjectId];
    if (!entry) return { ok: false, error: 'NO_ORDER' };
    setBusy(subjectId);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/student/refund-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({ order_id: entry.order_id }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) return { ok: false, error: json.error };
      setMap((prev) => ({ ...prev, [subjectId]: { ...entry, state: 'requested' } }));
      return { ok: true };
    } catch {
      return { ok: false };
    } finally {
      setBusy(null);
    }
  }, [map]);

  return { stateFor, requestRefund, windowHours, busy, reload };
}
