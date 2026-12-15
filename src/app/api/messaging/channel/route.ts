import { NextResponse } from 'next/server';
import { getMessagingChannel } from '@/lib/messaging/channel';
import { waLoginEnabled } from '@/lib/messaging/wa-login-flag';

export const dynamic = 'force-dynamic';

/**
 * GET /api/messaging/channel — which channel the platform sends codes on.
 *
 * Public and read-only: the sign-in screens need it to label their own buttons honestly. It says
 * nothing about any account and reveals no secret — only whether this platform currently speaks
 * WhatsApp, Telegram or SMS.
 */
export async function GET() {
  return NextResponse.json(
    // waLogin tells the sign-in panel whether a WhatsApp code can actually be requested today, so it
    // never offers a button that cannot deliver.
    { channel: await getMessagingChannel(), waLogin: waLoginEnabled() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
