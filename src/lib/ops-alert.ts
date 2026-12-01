import { supabaseServer } from '@/lib/supabase-server';
import { notifyUsers } from '@/lib/notifications-service';
import { isBotConfigured, sendBotMessage } from '@/lib/telegram-bot';

export type OpsAlertCategory = 'payment' | 'cron' | 'notification' | 'security' | 'system';

const LABELS: Record<OpsAlertCategory, string> = {
  payment: 'مدفوعات',
  cron: 'مهمة مجدولة',
  notification: 'إشعارات',
  security: 'أمان',
  system: 'النظام',
};

/**
 * Raise an operational alert for the platform owner (superadmin).
 *  - At most ONE alert per issueKey per hour (counted in DB, works across serverless instances).
 *  - Channels: in-app notification + push (always), and Telegram when the bot is configured and a
 *    superadmin has linked Telegram. Free, no extra service.
 * Never throws and never includes personal data: pass short technical messages only.
 */
export async function raiseOpsAlert(category: OpsAlertCategory, issueKey: string, message: string): Promise<boolean> {
  try {
    const { data: send, error } = await supabaseServer.rpc('ops_alert_should_send', {
      p_key: issueKey,
      p_category: category,
      p_message: message,
    });
    if (error || send !== true) return false;

    const { data: admins } = await supabaseServer.from('users').select('id').eq('role', 'superadmin');
    const ids = (admins || []).map((a: { id: string }) => a.id);
    const title = `تنبيه تشغيلي: ${LABELS[category]}`;
    const body = message.slice(0, 300);
    if (ids.length) await notifyUsers(ids, 'system', title, body);

    if (isBotConfigured() && ids.length) {
      const { data: chats } = await supabaseServer
        .from('otp_codes')
        .select('telegram_chat_id, created_at')
        .in('user_id', ids)
        .not('telegram_chat_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1);
      const chatId = chats?.[0]?.telegram_chat_id as number | undefined;
      if (chatId) await sendBotMessage(chatId, `⚠️ ${title}\n${body}`);
    }
    return true;
  } catch (e) {
    console.error('[ops-alert] failed', e instanceof Error ? e.message : e);
    return false;
  }
}
