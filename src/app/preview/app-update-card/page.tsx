'use client';

import { useEffect, useState } from 'react';
import AppUpdateCard from '@/components/shared/app-update-card';

// Temporary preview harness: renders the app update card as the phone sees it, without a login.
// Deleted right after the screenshots are taken.
export default function AppUpdateCardPreview() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (window as unknown as { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      nativePromise: () => Promise.resolve({ version: '0.4.73', build: '73' }),
    };
    setReady(true);
  }, []);

  return (
    <div dir="rtl" className="min-h-screen bg-background p-4">
      <div className="mx-auto max-w-md space-y-4">
        {ready && <AppUpdateCard />}
      </div>
    </div>
  );
}
