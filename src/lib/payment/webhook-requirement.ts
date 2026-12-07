/**
 * Gateways whose only confirmation path is their webhook.
 *
 * A provider lands here when it can neither sign the redirect back to us nor be
 * read back by its own API, so the webhook is the one place a payment can be
 * confirmed. Such a gateway must not be the default while its webhook URL is
 * empty: the student's money is taken and the order never activates.
 *
 * Paymob is not here — it signs its redirect and can be read back.
 */
const WEBHOOK_ONLY_PROVIDERS = new Set<string>(['kashier']);

export function requiresWebhook(provider: string): boolean {
  return WEBHOOK_ONLY_PROVIDERS.has(provider);
}

/** The configured webhook URL for a gateway, trimmed, or null when empty. */
export function configuredWebhookUrl(configuration: Record<string, unknown> | undefined | null): string | null {
  const raw = configuration?.serverWebhook;
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  return url ? url : null;
}

/**
 * Why this gateway cannot be the default yet, or null when it can.
 * Only webhook-only providers are checked; the message is what the admin sees.
 */
export function defaultGatewayBlocker(provider: string, configuration: Record<string, unknown> | undefined | null): string | null {
  if (!requiresWebhook(provider)) return null;
  if (configuredWebhookUrl(configuration)) return null;
  return 'هذه البوابة تؤكّد الدفع من الـwebhook فقط، ورابط الـwebhook غير مسجّل. اكتب رابط الـwebhook أولاً، وإلا تُحصَّل الفلوس ولا يُفعَّل الاشتراك.';
}
