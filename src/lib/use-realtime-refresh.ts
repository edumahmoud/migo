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

    const channel = supabase.channel(`live-stats-${Math.random().toString(36).slice(2)}`);
    for (const table of list) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, fire);
    }
    channel.subscribe();

    const onVisible = () => {
      if (document.visibilityState === 'visible') fire();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      void supabase.removeChannel(channel);
    };
  }, [key]);
}
