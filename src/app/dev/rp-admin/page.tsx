'use client';

import { useEffect, useState } from 'react';
import Dashboard from '@/components/admin/admin-dashboard';

const OLD = 'min-h-screen bg-gradient-to-b from-slate-50 via-slate-50/50 to-sky-50/30';
const NEW = 'min-h-screen bg-gradient-to-b from-slate-50 via-slate-50/50 to-sky-50/30 dark:from-background dark:via-background dark:to-sky-500/10';

const profile = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'qa-preview@example.com',
  full_name: 'سارة أحمد',
  name: 'سارة أحمد',
  role: 'admin',
  is_active: true,
  is_banned: false,
  created_at: '2026-01-01T00:00:00.000Z',
  avatar_url: null,
  phone: null,
  student_code: 'ST-1001',
  grade: null,
  institution_id: null,
} as never;

export default function Page() {
  const [old, setOld] = useState<boolean | null>(null);
  useEffect(() => {
    const orig = window.fetch;
    window.fetch = async (i: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof i === 'string' ? i : i instanceof URL ? i.href : i.url;
      if (url.includes('supabase.co')) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      return orig(i as RequestInfo, init);
    };
    document.documentElement.classList.add('dark');
    const q = new URLSearchParams(window.location.search);
    if (q.get('as') === 'superadmin') (profile as { role: string }).role = 'superadmin';
    setOld(q.get('shell') === 'old');
  }, []);
  if (old === null) return null;
  return (
    <div dir="rtl" className={old ? OLD : NEW}>
      <div className="fixed top-2 start-2 z-[2147483647] rounded-md bg-black/75 px-2 py-1 text-[11px] font-semibold text-white">
        {old ? 'قبل' : 'بعد'} · admin
      </div>
      <Dashboard profile={profile} onSignOut={() => {}} />
    </div>
  );
}
