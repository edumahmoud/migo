'use client';

import { useEffect, useRef } from 'react';
import { supabase } from '@/lib/supabase';

/**
 * Keeps dashboard statistic cards live: subscribes to Postgres change events
 * on the given tables and calls onRefresh (debounced) when any row changes.
 * Event payloads are ignored on purpose — the callback re-fetches through the
 * authorized API routes, so no row data travels outside RLS. One realtime
 * channel per hook instance; also refreshes when the tab becomes visible.
 */
export function useRealtimeRefresh(tables: readonly string[], onRefresh: () => void) {
  const cbRef = useRef(onRefresh);
  cbRef.current = onRefresh;
  const key = tables.join(',');

  useEffect(() => {
    const list = key.split(',').filter(Boolean);
    if (!list.length) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const fire = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => cbRef.current(), 800);
    };

    // A dropped or failed channel used to stay dead silently until the next page
    // load (a long-lived app session, e.g. the APK webview, would go stale).
    // Re-subscribe with backoff on CHANNEL_ERROR / TIMED_OUT / unexpected CLOSED,
    // and when the tab becomes visible again while not joined.
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    let joined = false;
    let disposed = false;

    const subscribe = () => {
      if (disposed) return;
      channel = supabase.channel(`live-stats-${Math.random().toString(36).slice(2)}`);
      for (const table of list) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table }, fire);
      }
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') { joined = true; tries = 0; return; }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          joined = false;
          if (disposed || retry) return;
          const wait = Math.min(30000, 4000 * 2 ** tries++);
          retry = setTimeout(() => {
            retry = null;
            if (disposed) return;
            if (channel) void supabase.removeChannel(channel);
            subscribe();
          }, wait);
        }
      });
    };
    subscribe();

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      fire();
      if (!joined && !retry && !disposed) {
        if (channel) void supabase.removeChannel(channel);
        subscribe();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVisible);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [key]);
}
