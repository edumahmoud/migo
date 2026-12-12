/**
 * SMS provider contract.
 *
 * A provider is an external service that delivers a text message to a phone.
 * The rest of the platform never talks to a provider directly: it calls
 * `sendSms`, which resolves the configured provider from this registry and
 * records every attempt in `sms_messages`.
 *
 * Adding a real provider means writing one adapter that implements
 * SmsProvider and registering it — no call site changes.
 */

export interface SmsSendRequest {
  /** E.164 phone number, e.g. +201555614624. */
  to: string;
  /** The message text. */
  body: string;
  /** Short label for what this message is for, e.g. 'otp_verification'. */
  purpose: string;
  /** The user the message belongs to, when there is one. */
  userId?: string | null;
}

export interface SmsSendResult {
  ok: boolean;
  /** The provider's own message id, when it returned one. */
  providerMessageId: string | null;
  /** Safe failure reason (never contains the message text or the full number). */
  error: string | null;
}

export interface SmsProvider {
  /** Stable id stored in institution_settings.sms_provider, e.g. 'stub'. */
  readonly providerId: string;
  /** False for the stub: it records the message and sends nothing. */
  readonly deliversRealMessages: boolean;
  send(request: SmsSendRequest): Promise<SmsSendResult>;
}

class SmsProviderRegistryImpl {
  private providers = new Map<string, SmsProvider>();

  register(provider: SmsProvider): void {
    this.providers.set(provider.providerId, provider);
  }

  unregister(providerId: string): void {
    this.providers.delete(providerId);
  }

  get(providerId: string): SmsProvider | null {
    return this.providers.get(providerId) ?? null;
  }

  list(): SmsProvider[] {
    return Array.from(this.providers.values());
  }
}

export const SmsProviderRegistry = new SmsProviderRegistryImpl();

/**
 * The stub provider: it delivers nothing and always reports success so the
 * whole flow can be exercised end to end without a contract or a bill. The
 * delivery log still records every message, so the admin can read exactly what
 * would have been sent.
 */
export const stubSmsProvider: SmsProvider = {
  providerId: 'stub',
  deliversRealMessages: false,
  async send(request: SmsSendRequest): Promise<SmsSendResult> {
    return {
      ok: true,
      providerMessageId: `stub-${Date.now()}-${request.purpose}`,
      error: null,
    };
  },
};

SmsProviderRegistry.register(stubSmsProvider);
