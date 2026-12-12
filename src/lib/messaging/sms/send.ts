import { supabaseServer } from '@/lib/supabase-server';
import { SmsProviderRegistry, stubSmsProvider, type SmsProvider, type SmsSendResult } from './provider';

/**
 * Send an SMS through the configured provider, and record every attempt.
 *
 * - The provider comes from institution_settings.sms_provider ('stub' by
 *   default). An unknown id falls back to the stub, so a misconfigured
 *   provider can never silently send through the wrong service.
 * - A failed attempt is retried once (two attempts total). Every attempt
 *   updates the same `sms_messages` row, so the admin sees one message with
 *   its attempt count and the last error, not a pile of duplicates.
 * - Nothing here decides policy: OTP TTL and attempt limits stay with the
 *   verification code itself.
 */

export const SMS_MAX_ATTEMPTS = 2;

export interface SendSmsInput {
  to: string;
  body: string;
  purpose: string;
  userId?: string | null;
  /** Test seam: bypass the settings lookup. */
  provider?: SmsProvider;
}

export interface SendSmsOutcome extends SmsSendResult {
  messageRowId: string | null;
  provider: string;
  attempts: number;
  /** True when the provider only pretended to send (the stub). */
  simulated: boolean;
}

async function resolveProvider(explicit?: SmsProvider): Promise<SmsProvider> {
  if (explicit) return explicit;
  let configured = 'stub';
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('sms_provider')
      .limit(1)
      .maybeSingle();
    configured = ((data as { sms_provider?: string | null } | null)?.sms_provider ?? 'stub').trim() || 'stub';
  } catch {
    configured = 'stub';
  }
  return SmsProviderRegistry.get(configured) ?? stubSmsProvider;
}

export async function sendSms(input: SendSmsInput): Promise<SendSmsOutcome> {
  const provider = await resolveProvider(input.provider);

  // One row per message; the attempts below update it.
  let messageRowId: string | null = null;
  try {
    const { data } = await supabaseServer
      .from('sms_messages')
      .insert({
        user_id: input.userId ?? null,
        phone: input.to,
        provider: provider.providerId,
        purpose: input.purpose,
        body: input.body,
        status: 'queued',
      })
      .select('id')
      .single();
    messageRowId = (data as { id?: string } | null)?.id ?? null;
  } catch {
    // Logging must never block the message itself.
    messageRowId = null;
  }

  let last: SmsSendResult = { ok: false, providerMessageId: null, error: 'not_attempted' };
  let attempts = 0;

  for (let attempt = 1; attempt <= SMS_MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    try {
      last = await provider.send({
        to: input.to,
        body: input.body,
        purpose: input.purpose,
        userId: input.userId ?? null,
      });
    } catch (err) {
      last = {
        ok: false,
        providerMessageId: null,
        error: err instanceof Error ? err.message.slice(0, 200) : 'provider_error',
      };
    }
    if (last.ok) break;
  }

  if (messageRowId) {
    try {
      await supabaseServer
        .from('sms_messages')
        .update({
          status: last.ok ? 'sent' : 'failed',
          provider_message_id: last.providerMessageId,
          error: last.ok ? null : last.error,
          attempts,
          sent_at: last.ok ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', messageRowId);
    } catch {
      // The send already happened; a failed log update is not worth failing on.
    }
  }

  return {
    ...last,
    messageRowId,
    provider: provider.providerId,
    attempts,
    simulated: !provider.deliversRealMessages,
  };
}
