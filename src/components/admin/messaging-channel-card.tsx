'use client';

/**
 * The platform's messaging channel: Telegram bot or an SMS provider.
 *
 * The default is Telegram, exactly as before. Switching to SMS only changes
 * which channel the platform uses — it does not sign a contract or activate a
 * provider. Until a real provider is configured, the stub records every
 * message it would have sent (visible in the delivery log) and sends nothing.
 */

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, MessageCircle, MessageSquare, Save, Send } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';

type Channel = 'telegram' | 'authevo' | 'sms';

interface ProviderInfo {
  id: string;
  delivers_real_messages: boolean;
}

export default function MessagingChannelCard() {
  const { t } = useTranslations();
  const [channel, setChannel] = useState<Channel>('telegram');
  const [savedChannel, setSavedChannel] = useState<Channel>('telegram');
  const [provider, setProvider] = useState('stub');
  const [senderName, setSenderName] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/messaging-channel', { headers: await getCachedAuthHeaders() });
        const d = await res.json();
        if (!alive || !d?.success) return;
        const saved: Channel = d.channel === 'sms' ? 'sms' : d.channel === 'authevo' ? 'authevo' : 'telegram';
        setChannel(saved);
        setSavedChannel(saved);
        setProvider(d.provider ?? 'stub');
        setSenderName(d.sender_name ?? '');
        setProviders(Array.isArray(d.providers) ? d.providers : []);
      } catch {
        // Keep the defaults on screen.
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const changed = channel !== savedChannel;
  const activeProvider = providers.find((p) => p.id === provider);
  const simulated = activeProvider ? !activeProvider.delivers_real_messages : true;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/messaging-channel', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ channel, provider, sender_name: senderName }),
      });
      const d = await res.json();
      if (!d?.success) throw new Error(d?.error || 'save_failed');
      setSavedChannel(channel);
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSaving(false);
    }
  };

  // Only Telegram delivers today. WhatsApp needs the Authevo account in Live mode and
  // SMS has no provider at all, so both are shown and switched off with the reason
  // printed under them — an option that silently does nothing is worse than no option.
  const options: { id: Channel; label: string; hint: string; icon: typeof Send; ready: boolean }[] = [
    { id: 'telegram', label: 'تليجرام', hint: 'الكود بيتبعت من بوت تليجرام (السلوك الحالي).', icon: Send, ready: true },
    { id: 'authevo', label: 'واتساب (Authevo)', hint: 'الكود بيتبعت على واتساب من Authevo — لسه محتاج تفعيل الحساب على Live mode.', icon: MessageCircle, ready: false },
    { id: 'sms', label: 'رسالة SMS', hint: 'مش متاح دلوقتي: كل مزودي الرسايل في مصر بيطلبوا سجل تجاري أو بطاقة ضريبية.', icon: MessageSquare, ready: false },
  ];

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4 pb-0">
        <CardTitle className="flex items-center gap-2 whitespace-nowrap text-sm font-semibold">
          <MessageSquare className="h-4 w-4 shrink-0 text-sky-700 dark:text-foreground" />
          قناة الرسايل
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 px-4">
        <div className="flex flex-wrap gap-2">
          {options.map((opt) => {
            const Icon = opt.icon;
            const active = channel === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setChannel(opt.id)}
                disabled={loading || saving || !opt.ready}
                title={opt.ready ? undefined : opt.hint}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? 'border-sky-600 bg-sky-600 text-white dark:border-sky-600 dark:bg-sky-600 dark:text-white'
                    : 'bg-background hover:bg-muted'
                }`}
              >
                <Icon className="h-4 w-4" />
                {opt.label}
                {!opt.ready && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium">لسه</span>}
              </button>
            );
          })}
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">
          {options.find((o) => o.id === channel)?.hint}
        </p>

        {savedChannel !== 'telegram' && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
            القناة المحفوظة حاليًا «{savedChannel === 'sms' ? 'SMS' : 'واتساب'}» مش بتوصّل رسايل فعلًا، والكود بيتبعت على تليجرام زي ما هو. رجّعها تليجرام عشان الشكل يبقى زي السلوك.
            <button
              type="button"
              onClick={() => setChannel('telegram')}
              className="ms-2 rounded-md border border-amber-400 px-2 py-0.5 font-medium hover:bg-amber-100 dark:border-amber-400/50 dark:hover:bg-amber-500/20"
            >
              رجّعها تليجرام
            </button>
          </div>
        )}

        {channel === 'sms' && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[8rem] flex-1">
              <span className="text-[10px] font-medium text-muted-foreground">اسم المرسل</span>
              <Input
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="AttenDo"
                className="mt-1 h-9 text-sm"
                disabled={loading || saving}
              />
            </label>
            <p className="text-[10px] leading-4 text-muted-foreground">
              المزوّد الحالي: <span className="font-medium">{provider}</span>
              {simulated ? ' — تجريبي: الرسايل بتتسجل ومش بتتبعت لحد ما يتم تفعيل مزوّد حقيقي.' : ''}
            </p>
          </div>
        )}

        <div>
          <Button
            type="button"
            size="sm"
            className="h-9 gap-1.5 bg-sky-600 text-white hover:bg-sky-700 dark:border-sky-600 dark:bg-sky-600 dark:text-white dark:hover:bg-sky-700"
            onClick={save}
            disabled={!changed || loading || saving}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {t('common.save')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
