'use client';

import { useState } from 'react';
import { Loader2, LogIn, MonitorSmartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { endOtherSessionsAndContinue } from '@/lib/session-refusal-client';

/**
 * What a student sees when the server refused this session because the account is
 * open somewhere else.
 *
 * Two ways out, and both are one press: end the other session and continue here, or
 * sign in from here. No dead end, and nothing here assumes the student knows what a
 * "session" is.
 */
export function SessionConflictDialog({
  message,
  onSignIn,
}: {
  message: string;
  onSignIn: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState<'end' | 'in' | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const endOthers = async () => {
    setBusy('end');
    setNote(null);
    try {
      const result = await endOtherSessionsAndContinue();
      if (result.action === 'signed-out') {
        // Nothing else is open, or the calls did not go through: the login screen is
        // the honest next step.
        await onSignIn();
      }
      // 'reloaded' reloads the page itself; this component goes with it.
    } catch {
      setNote('تعذّر إنهاء الجلسة الأخرى الآن. يمكنك تسجيل الدخول من هنا والمتابعة.');
    } finally {
      setBusy(null);
    }
  };

  const signIn = async () => {
    setBusy('in');
    try {
      await onSignIn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={() => { /* only the two buttons close this */ }}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader>
          <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-sky-100 dark:bg-sky-900/40">
            <MonitorSmartphone className="h-6 w-6 text-sky-600 dark:text-sky-300" />
          </div>
          <DialogTitle className="text-center text-lg">الجلسة مفتوحة على جهاز آخر</DialogTitle>
          <DialogDescription className="text-center leading-relaxed">
            {message}
          </DialogDescription>
        </DialogHeader>

        {note && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
            {note}
          </p>
        )}

        <div className="mt-2 flex flex-col gap-2">
          <Button onClick={endOthers} disabled={busy !== null} className="w-full">
            {busy === 'end' ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            اقفل الجلسة التانية وكمّل من هنا
          </Button>
          <Button onClick={signIn} disabled={busy !== null} variant="outline" className="w-full">
            {busy === 'in' ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <LogIn className="me-2 h-4 w-4" />}
            تسجيل الدخول من هنا
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
