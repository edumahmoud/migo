import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * Fetch a PDF receipt with the caller's auth header and open it in a new tab
 * (falls back to download). `lang` follows the account language.
 */
export async function openReceipt(path: string, lang: 'ar' | 'en'): Promise<{ ok: boolean; error?: string }> {
  // Open the tab synchronously so popup blockers allow it.
  const win = typeof window !== 'undefined' ? window.open('', '_blank') : null;
  try {
    const res = await fetch(`${path}?lang=${lang}`, { headers: await getCachedAuthHeaders() });
    if (!res.ok) {
      win?.close();
      let error: string | undefined;
      try { error = (await res.json())?.error; } catch { /* ignore */ }
      return { ok: false, error };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    if (win) {
      win.location.href = url;
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = 'receipt.pdf';
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
    return { ok: true };
  } catch {
    win?.close();
    return { ok: false };
  }
}
