'use client';

/**
 * DEV ONLY — the startup loading screen with the cloud backdrop, so the drift can
 * be captured mid-animation. Returns null in a production build.
 *   /dev/loader-preview?frame=390x844
 */

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import LearningLoader from '@/components/shared/learning-loader';
import CloudBackdrop from '@/components/shared/cloud-backdrop';

export default function LoaderPreviewPage() {
  const [frame, setFrame] = useState<string | null>(null);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    setFrame(p.get('frame'));
  }, []);

  if (process.env.NODE_ENV === 'production') return null;
  if (frame === null) return <div className="min-h-screen bg-sky-50" />;

  const [w, h] = frame.split('x');
  const screen = (
    <div dir="rtl" className="relative flex h-full w-full items-center justify-center overflow-hidden bg-gradient-to-br from-sky-50 via-slate-50 to-teal-50/30">
      <CloudBackdrop />
      <div className="relative flex flex-col items-center gap-4">
        <LearningLoader />
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-sky-700 dark:text-foreground" />
          <span className="text-sm font-medium text-sky-800 dark:text-foreground">جارى التحميل...</span>
        </div>
      </div>
    </div>
  );

  return (
    <div style={{ position: 'fixed', inset: 0, width: Number(w) || 390, height: Number(h) || 844 }}>
      {screen}
    </div>
  );
}
