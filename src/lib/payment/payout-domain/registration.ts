/**
 * Payout Adapter Registration — Phase 13 Step 4
 *
 * Registers the development stub adapter with the
 * PayoutProviderRegistry. This enables the payout execution
 * domain to resolve a provider for any method_type + EGP currency
 * during development/testing.
 *
 * NO real provider (Paymob/Fawry/InstaPay/wallet/bank) is
 * registered here. Real providers will be added in future steps.
 *
 * To use in production: unregister the dev stub and register
 * real provider adapters instead.
 */

import { PayoutProviderRegistry } from './provider-registry';
import { paymobDisbursementAdapter } from './adapters/paymob-disbursement-adapter';
import { isAutoPayoutLive } from './adapters/paymob-payout-config';
import { kashierTransferAdapter } from './adapters/kashier-transfer-adapter';
import { isKashierTransfersConfigured } from './adapters/kashier-transfer-config';
import { devStubPayoutAdapter } from './adapters/dev-stub-adapter';

/**
 * Register the development stub adapter.
 * Safe to call multiple times — checks if already registered.
 */
export function registerDevStubAdapter(): void {
  if (!PayoutProviderRegistry.getProvider('dev-stub')) {
    PayoutProviderRegistry.register(devStubPayoutAdapter);
  }
}

/**
 * Unregister the development stub adapter.
 * Call this before registering real providers in production.
 */
export function unregisterDevStubAdapter(): void {
  PayoutProviderRegistry.unregister('dev-stub');
}

/**
 * Register the real Paymob adapter, but ONLY when auto-payout is live
 * (AUTO_PAYOUT_FEATURE_ENABLED=true AND PAYMOB_PAYOUT_* credentials set).
 * With the flag off nothing is registered, so no payout can reach Paymob.
 * Safe to call repeatedly.
 */
export function ensurePayoutProviders(): void {
  if (isAutoPayoutLive() && !PayoutProviderRegistry.getProvider(paymobDisbursementAdapter.providerId)) {
    PayoutProviderRegistry.register(paymobDisbursementAdapter);
  }
  // When real payouts are live, the fake stub must never win resolution.
  if (isAutoPayoutLive()) PayoutProviderRegistry.unregister('dev-stub');
  if (!isAutoPayoutLive() && PayoutProviderRegistry.getProvider(paymobDisbursementAdapter.providerId)) {
    PayoutProviderRegistry.unregister(paymobDisbursementAdapter.providerId);
  }

  // Kashier Transfers is registered as soon as its own credentials exist
  // (test keys included). Nothing is sent until a settlement explicitly
  // picks this provider, and the payout service still asks for a live gate.
  if (isKashierTransfersConfigured() && !PayoutProviderRegistry.getProvider(kashierTransferAdapter.providerId)) {
    PayoutProviderRegistry.register(kashierTransferAdapter);
  }
  if (!isKashierTransfersConfigured() && PayoutProviderRegistry.getProvider(kashierTransferAdapter.providerId)) {
    PayoutProviderRegistry.unregister(kashierTransferAdapter.providerId);
  }
}

// The dev stub fakes success. Never register it in production.
if (process.env.NODE_ENV !== 'production') {
  registerDevStubAdapter();
}
