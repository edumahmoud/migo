'use client';

import { useEffect, useState } from 'react';

export type MessagingChannel = 'telegram' | 'authevo' | 'sms';

/**
 * The channel the platform is set to, so a sign-in screen can name it instead of guessing Telegram.
 * Falls back to Telegram while loading, which is the platform default and the pre-existing behaviour.
 */
export function useMessagingChannel(): MessagingChannel {
  const [channel, setChannel] = useState<MessagingChannel>('telegram');
  useEffect(() => {
    let alive = true;
    fetch('/api/messaging/channel', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j?.channel === 'authevo' || j?.channel === 'sms' || j?.channel === 'telegram') setChannel(j.channel);
      })
      .catch(() => { /* keep the default */ });
    return () => { alive = false; };
  }, []);
  return channel;
}
