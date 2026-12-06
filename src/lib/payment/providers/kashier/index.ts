/**
 * Kashier Adapter — Public Exports + Registry Registration.
 * Importing this module makes the Kashier adapter available to every route.
 */

export { KashierAdapter, kashierAdapter } from './adapter';
export type { KashierCredentials, KashierConfiguration } from './types';
export { computeKashierSignature, verifyKashierSignature, buildKashierSignaturePayload } from './hmac';
export { createPaymentSession, refundOrder, kashierBaseUrl } from './client';

import { GatewayRegistry } from '../../registry';
import { KashierAdapter } from './adapter';

GatewayRegistry.register('kashier', new KashierAdapter());
