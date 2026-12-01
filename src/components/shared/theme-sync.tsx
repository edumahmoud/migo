'use client';

import { useEffect } from 'react';
import { supabase } from '@/lib/supabase';

/**
 * Theme rule:
 *  - Signed out (login screen and other pre-login pages): follow the DEVICE light/dark setting only.
 *  - Signed in: use the user's saved choice (localStorage 'attendo-theme', default light).
 * Signing out never erases the saved choice; it just stops applying it until the next sign-in.
 * (The first paint is decided by the inline script in layout.tsx; this keeps it right afterwards.)
 */
export default function ThemeSync() {
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    let signedIn = /(?:^|;\s*)sb-[^=;]*-auth-token/.test(document.cookie);

    const apply = () => {
      let dark: boolean;
      if (signedIn) {
        let stored: string | null = null;
        try { stored = localStorage.getItem('attendo-theme'); } catch { /* ignore */ }
        dark = stored === 'dark';
      } else {
        dark = mq.matches;
      }
      document.documentElement.classList.toggle('dark', dark);
    };

    const onMq = () => { if (!signedIn) apply(); };
    mq.addEventListener('change', onMq);
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED') return;
      const now = !!session;
      if (now !== signedIn) { signedIn = now; apply(); }
    });
    supabase.auth.getSession().then(({ data }) => {
      const now = !!data.session;
      if (now !== signedIn) { signedIn = now; apply(); }
    });
    return () => { mq.removeEventListener('change', onMq); sub.subscription.unsubscribe(); };
  }, []);
  return null;
}
