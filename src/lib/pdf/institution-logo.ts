import { supabaseServer } from '@/lib/supabase-server';
import { loadInstitutionLogo, type ReceiptLogo } from '@/lib/pdf/receipt';

/** Institution logo as set at the moment the receipt is issued (null if none or unsupported format). */
export async function getReceiptLogo(): Promise<ReceiptLogo | null> {
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('logo_url')
      .limit(1)
      .maybeSingle();
    return await loadInstitutionLogo((data as { logo_url: string | null } | null)?.logo_url);
  } catch {
    return null;
  }
}
