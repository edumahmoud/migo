'use client';

import { useAuthStore } from '@/stores/auth-store';
import { SessionConflictDialog } from '@/components/shared/session-conflict-dialog';

/**
 * Mounts the refusal dialog wherever the app is: it is driven by the auth store, so
 * it appears on any screen — the dashboard, a course, the settings page — the moment
 * the server says this session is not the one the account is open on.
 */
export function SessionConflictGate() {
  const message = useAuthStore((s) => s.sessionKickedMessage);
  const signOut = useAuthStore((s) => s.signOut);
  if (!message) return null;
  return <SessionConflictDialog message={message} onSignIn={signOut} />;
}
