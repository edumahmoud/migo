/**
 * XPay Adapter — Public Exports + Registry Registration.
 * Importing this module makes the XPay adapter available to every route.
 */

export { XPayAdapter, xpayAdapter } from './adapter';
export type { XPayCredentials, XPayConfiguration } from './types';
export { verifyXPaySignature } from './hmac';
export { createCheckoutSession, getCheckoutSession, createRefund, XPAY_API_BASE } from './client';

import { GatewayRegistry } from '../../registry';
import { XPayAdapter } from './adapter';

GatewayRegistry.register('xpay', new XPayAdapter());
