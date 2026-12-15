'use client';

import { useEffect, useState } from 'react';

export type MessagingChannel = 'telegram' | 'authevo' | 'sms';

/**
 * The channel the platform is set to, so a sign-in screen can name it instead of guessing Telegram.
 * Falls back to Telegram while loading, which is the platform default and the pre-existing behaviour.
 */
export function useMessagingChannel(): MessagingChannel {
  return useMessagingState().channel;
}

/** The channel plus whether a WhatsApp sign-in code can be requested at all today. */
export function useMessagingState(): { channel: MessagingChannel; waLogin: boolean } {
  const [channel, setChannel] = useState<MessagingChannel>('telegram');
  const [waLogin, setWaLogin] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch('/api/messaging/channel', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j?.channel === 'authevo' || j?.channel === 'sms' || j?.channel === 'telegram') setChannel(j.channel);
        setWaLogin(j?.waLogin === true);
      })
      .catch(() => { /* keep the default */ });
    return () => { alive = false; };
  }, []);
  return { channel, waLogin };
}
