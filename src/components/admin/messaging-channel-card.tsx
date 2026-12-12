'use client';

/**
 * The platform's messaging channel: Telegram, WhatsApp (Authevo) or SMS.
 *
 * The default is Telegram, exactly as before. Switching the channel only
 * changes which channel the platform uses — it does not sign a contract or
 * activate a provider. Two of the three choices can be saved while they still
 * cannot deliver, so the card says plainly what the user will actually
 * receive today instead of leaving the admin to guess.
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

const WARNING_CLASS =
  'rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200';

export default function MessagingChannelCard() {
  const { t } = useTranslations();
  const [channel, setChannel] = useState<Channel>('telegram');
  const [savedChannel, setSavedChannel] = useState<Channel>('telegram');
  const [provider, setProvider] = useState('stub');
  const [senderName, setSenderName] = useState('');
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [whatsappConfigured, setWhatsappConfigured] = useState(false);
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
        setWhatsappConfigured(d.whatsapp_configured === true);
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

  const options: { id: Channel; label: string; hint: string; icon: typeof Send }[] = [
    { id: 'telegram', label: 'تليجرام', hint: 'الكود بيتبعت من بوت تليجرام (السلوك الحالي).', icon: Send },
    { id: 'authevo', label: 'واتساب', hint: 'الكود بيتبعت على واتساب عن طريق Authevo، والرقم اللي مش على واتساب بيرجع لتليجرام.', icon: MessageCircle },
    { id: 'sms', label: 'رسايل SMS', hint: 'الكود بيتبعت رسالة SMS على رقم الموبايل.', icon: MessageSquare },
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
                disabled={loading || saving}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'bg-background hover:bg-muted'
                }`}
              >
                <Icon className="h-4 w-4" />
                {opt.label}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] leading-5 text-muted-foreground">
          {options.find((o) => o.id === channel)?.hint}
        </p>

        {channel === 'sms' && (
          <div className={WARNING_CLASS}>
            <span className="font-semibold">قناة SMS لسه مش مفعّلة: </span>
            مفيش مزوّد رسايل متوصّل، فالكود بيروح تليجرام زي الأول. الاختيار بيتحفظ، لكن اللي بيوصل المستخدم دلوقتي هو رسالة تليجرام.
          </div>
        )}

        {channel === 'authevo' && !whatsappConfigured && (
          <div className={WARNING_CLASS}>
            <span className="font-semibold">واتساب مش متظبّط على السيرفر: </span>
            مفيش مفتاح Authevo، فالكود هيرجع يتبعت على تليجرام لحد ما المفتاح يتضاف.
          </div>
        )}

        {channel === 'sms' && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[8rem] flex-1">
              <span className="text-[11px] font-medium text-muted-foreground">اسم المرسل</span>
              <Input
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="AttenDo"
                className="mt-1 h-9 text-sm"
                disabled={loading || saving}
              />
            </label>
            <p className="text-[11px] leading-5 text-muted-foreground">
              المزوّد الحالي: <span className="font-medium">{provider}</span>
              {simulated ? ' (تجريبي: بيسجّل الرسايل ومش بيبعت حاجة)' : ''}
            </p>
          </div>
        )}

        <div>
          <Button
            type="button"
            size="sm"
            className="h-9 gap-1.5 bg-sky-600 text-white hover:bg-sky-700 dark:bg-sky-600 dark:text-white"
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
