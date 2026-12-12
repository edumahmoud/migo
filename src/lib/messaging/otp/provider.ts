/**
 * The contract for a one-time-code channel, and the registry that resolves one.
 *
 * Two shapes exist in the wild and they behave differently, so the contract says
 * which one a provider is instead of making every caller guess:
 *
 *   generatesCode: true  — the provider makes the code and checks it (Authevo). We
 *                          store only its message id and ask the provider to verify.
 *   generatesCode: false — the provider only carries text (Telegram, an SMS gateway).
 *                          We generate the code, keep the hash and compare it here.
 *
 * Adding a provider is one adapter file that registers itself: no route changes,
 * no new branch in the send or verify paths.
 */

export type OtpLanguage = 'ar' | 'en';

export interface OtpSendRequest {
  phone: string;
  language?: OtpLanguage;
}

/** A provider failure, expressed the same way whichever provider produced it. */
export interface OtpFailure {
  ok: false;
  /** Machine code from the provider, or a generic one we raise ourselves. */
  code: string;
  retryAfterSeconds?: number;
  telegramBotUrl?: string;
  retryable: boolean;
}

export type OtpSendResult =
  | { ok: true; messageId: string; channel: string; expiresIn: number; cooldownSeconds: number }
  | OtpFailure;

export type OtpVerifyResult =
  | { ok: true; verified: boolean }
  | OtpFailure;

export interface OtpProvider {
  /** Stable id, also the value stored on the otp_codes row. */
  readonly providerId: string;
  /** True when the provider itself creates and checks the code. */
  readonly generatesCode: boolean;
  send(request: OtpSendRequest): Promise<OtpSendResult>;
  /** Only meaningful when generatesCode is true. */
  verify?(phone: string, code: string): Promise<OtpVerifyResult>;
}

class OtpProviderRegistryImpl {
  private providers = new Map<string, OtpProvider>();

  register(provider: OtpProvider): void {
    this.providers.set(provider.providerId, provider);
  }

  get(providerId: string): OtpProvider | null {
    return this.providers.get(providerId) ?? null;
  }

  list(): OtpProvider[] {
    return Array.from(this.providers.values());
  }
}

export const OtpProviderRegistry = new OtpProviderRegistryImpl();
