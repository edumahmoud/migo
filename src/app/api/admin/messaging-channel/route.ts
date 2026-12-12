import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { getMessagingChannel, setMessagingChannel, type MessagingChannel } from '@/lib/messaging/channel';
import { SmsProviderRegistry } from '@/lib/messaging/sms/provider';

/**
 * The platform's messaging channel.
 *
 * GET  → { channel, provider, sender_name, providers, whatsapp_configured }
 * PUT  → { channel } (and optionally provider / sender_name)
 *
 * Admin only. Switching to 'sms' does not activate any provider: the stub
 * keeps working (it records what it would send) until a real provider is
 * configured and approved.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let provider = 'stub';
  let senderName: string | null = null;
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('sms_provider, sms_sender_name')
      .limit(1)
      .maybeSingle();
    const row = data as { sms_provider?: string | null; sms_sender_name?: string | null } | null;
    provider = (row?.sms_provider ?? 'stub').trim() || 'stub';
    senderName = row?.sms_sender_name ?? null;
  } catch {
    // Fall back to the stub; a read failure must not change the channel.
  }

  return NextResponse.json({
    success: true,
    channel: await getMessagingChannel(),
    provider,
    sender_name: senderName,
    providers: SmsProviderRegistry.list().map((p) => ({
      id: p.providerId,
      delivers_real_messages: p.deliversRealMessages,
    })),
    // Whether WhatsApp can actually deliver today. The card needs this to say
    // plainly that a code would still go to Telegram, instead of offering a
    // choice that silently does nothing.
    whatsapp_configured: Boolean(process.env.AUTHEVO_API_KEY),
  });
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const payload = (body ?? {}) as { channel?: unknown; provider?: unknown; sender_name?: unknown };

  const channel = payload.channel as MessagingChannel;
  if (channel !== 'telegram' && channel !== 'sms' && channel !== 'authevo') {
    return NextResponse.json({ success: false, error: 'قناة غير معروفة' }, { status: 400 });
  }

  const update: Record<string, unknown> = { messaging_channel: channel, updated_at: new Date().toISOString() };

  if (typeof payload.provider === 'string' && payload.provider.trim()) {
    const id = payload.provider.trim();
    if (!SmsProviderRegistry.get(id)) {
      return NextResponse.json({ success: false, error: 'مزوّد رسايل غير معروف' }, { status: 400 });
    }
    update.sms_provider = id;
  }
  if (typeof payload.sender_name === 'string') {
    update.sms_sender_name = payload.sender_name.trim() || null;
  }

  try {
    const { error } = await supabaseServer
      .from('institution_settings')
      .update(update)
      .not('id', 'is', null);
    if (error) {
      return NextResponse.json({ success: false, error: 'تعذر حفظ الإعداد', details: error.message }, { status: 500 });
    }
  } catch (err) {
    return NextResponse.json(
      { success: false, error: 'تعذر حفظ الإعداد', details: err instanceof Error ? err.message : 'unknown' },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true, channel: await getMessagingChannel() });
}
