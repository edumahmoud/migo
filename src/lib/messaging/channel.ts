import { supabaseServer } from '@/lib/supabase-server';

/**
 * The platform's messaging channel: how the platform reaches a user's phone.
 *
 *   'telegram' — today's behaviour: the Telegram bot sends the OTP.
 *   'authevo'  — Authevo sends and checks a WhatsApp code instead.
 *   'sms'      — an SMS provider adapter sends it instead.
 *
 * The setting lives on the single institution_settings row. The default is
 * 'telegram' so an existing deployment keeps working unchanged until an admin
 * switches it.
 */
export type MessagingChannel = 'telegram' | 'authevo' | 'sms';

export const DEFAULT_MESSAGING_CHANNEL: MessagingChannel = 'telegram';

export function parseMessagingChannel(value: unknown): MessagingChannel {
  if (value === 'sms') return 'sms';
  if (value === 'authevo') return 'authevo';
  return DEFAULT_MESSAGING_CHANNEL;
}

export async function getMessagingChannel(): Promise<MessagingChannel> {
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('messaging_channel')
      .limit(1)
      .maybeSingle();
    return parseMessagingChannel((data as { messaging_channel?: string | null } | null)?.messaging_channel);
  } catch {
    // A read failure must not silently switch the channel: keep Telegram.
    return DEFAULT_MESSAGING_CHANNEL;
  }
}

export async function setMessagingChannel(channel: MessagingChannel): Promise<{ ok: boolean; error?: string }> {
  if (channel !== 'telegram' && channel !== 'sms' && channel !== 'authevo') {
    return { ok: false, error: 'invalid_channel' };
  }
  try {
    const { error } = await supabaseServer
      .from('institution_settings')
      .update({ messaging_channel: channel, updated_at: new Date().toISOString() })
      .not('id', 'is', null);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'unknown' };
  }
}
