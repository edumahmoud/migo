import { supabaseServer } from '@/lib/supabase-server';
import { normalizePhoneToE164 } from '@/lib/phone-utils';

function normalizeCode(raw: string): string {
  return raw
    .replace(/[٠-٩۰-۹]/g, (d) => {
      const c = d.charCodeAt(0);
      return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
    })
    .replace(/\s+/g, '')
    .toUpperCase();
}

export interface TgLoginUser { id: string; email: string; phone: string | null; phone_verified: boolean | null }

/**
 * Resolves what the person typed on the Telegram-login screen: an email, a user code
 * (student / teacher / registration code) or the registered phone number.
 * Returns null when nothing matches or when the match is not unique (never guesses).
 */
export async function resolveTgLoginUser(rawIdentifier: unknown): Promise<TgLoginUser | null> {
  const raw = typeof rawIdentifier === 'string' ? rawIdentifier.trim().slice(0, 200) : '';
  if (!raw) return null;
  const cols = 'id, email, phone, phone_verified';

  if (raw.includes('@')) {
    const { data } = await supabaseServer.from('users').select(cols).ilike('email', raw.toLowerCase()).limit(2);
    return data && data.length === 1 ? (data[0] as TgLoginUser) : null;
  }

  const digitsOnly = /^[\d+\s\-().٠-٩۰-۹]+$/.test(raw);
  if (digitsOnly) {
    const latin = raw.replace(/[٠-٩۰-۹]/g, (d) => {
      const c = d.charCodeAt(0);
      return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
    });
    const e164 = normalizePhoneToE164(latin);
    if (e164 && /^\+\d{7,15}$/.test(e164)) {
      const { data } = await supabaseServer.from('users').select(cols).eq('phone', e164).limit(2);
      if (data && data.length === 1) return data[0] as TgLoginUser;
      if (data && data.length > 1) return null;
    }
  }

  const code = normalizeCode(raw).slice(0, 40);
  if (!/^[A-Z0-9-]{1,40}$/.test(code)) return null;
  const { data } = await supabaseServer
    .from('users')
    .select(cols)
    .or(`student_code.eq.${code},teacher_code.eq.${code},registration_code.eq.${code},admin_code.eq.${code}`)
    .limit(2);
  return data && data.length === 1 ? (data[0] as TgLoginUser) : null;
}
