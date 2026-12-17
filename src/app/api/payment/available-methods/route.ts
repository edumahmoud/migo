import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { decrypt } from '@/lib/payment/crypto';
// Register the provider adapters so the bridge can resolve them by name.
import '@/lib/payment/providers/all';
import { listProviderMethods } from '@/lib/payment/provider-bridge';

/**
 * GET /api/payment/available-methods
 *
 * Returns the payment methods available to the current user, based on
 * which global payment gateways are enabled.
 *
 * The student checkout modal uses this to show ONLY methods that are
 * actually configured and enabled — no more hardcoded Card/Fawry.
 *
 * Response:
 *   {
 *     success: true,
 *     methods: [
 *       { id: 'card', label: 'بطاقة (Visa/Mastercard)', icon: '💳', available: true },
 *       { id: 'fawry', label: 'فوري', icon: '🏪', available: false },
 *     ]
 *   }
 *
 * Logic:
 *   - 'card' is available if there's an enabled gateway with provider='paymob'
 *     (or any provider that supports card payments).
 *   - 'fawry' is available if there's an enabled gateway with provider='fawry'.
 * Manual teacher channels (payment_methods) were removed by v76 with the rest of
 * the old payment system, so this route only reports gateway-backed methods.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  try {
    // Fetch all enabled gateways.
    const { data: gateways, error } = await supabaseServer
      .from('payment_gateways')
      .select('id, provider, display_name, is_enabled, is_default, capabilities, credentials_encrypted, configuration_encrypted')
      .eq('is_enabled', true);

    if (error) {
      console.error('[available-methods] gateway query error:', error);
      // Fail-open: return card as default if we can't check.
      return NextResponse.json({
        success: true,
        methods: [
          { id: 'card', label: 'بطاقة (Visa/Mastercard)', icon: '💳', available: true },
        ],
      });
    }

    const enabledGateways = gateways ?? [];

    // Availability comes from each gateway's own adapter: it knows which methods
    // its saved settings enable (a wallet needs a wallet integration id, Fawry is
    // its own method, …). No provider is named here, so a new gateway shows up on
    // its own. Only booleans leave this route; credentials never do.
    const offered = new Set<string>();
    for (const g of enabledGateways as Array<Record<string, unknown>>) {
      const provider = typeof g.provider === 'string' ? g.provider : '';
      if (!provider || typeof g.credentials_encrypted !== 'string') continue;
      try {
        const creds = decrypt(g.credentials_encrypted);
        const configuration = typeof g.configuration_encrypted === 'string'
          ? (decrypt(g.configuration_encrypted) as Record<string, unknown>)
          : undefined;
        for (const method of listProviderMethods(provider, creds, configuration)) offered.add(method);
      } catch {
        // A gateway with unreadable credentials offers nothing.
      }
    }

    const hasCardGateway = offered.has('card');
    const hasWalletIntegration = offered.has('wallet');
    const hasFawryGateway = offered.has('fawry');

    const methods: Array<{
      id: string; label: string; icon: string; available: boolean;
    }> = [
      {
        id: 'card',
        label: 'بطاقة (Visa/Mastercard)',
        icon: '💳',
        available: hasCardGateway,
      },
      {
        id: 'wallet',
        label: 'محفظة إلكترونية',
        icon: '📱',
        available: hasWalletIntegration,
      },
      {
        id: 'fawry',
        label: 'فوري',
        icon: '🏪',
        available: hasFawryGateway,
      },
    ];

    // Filter to only available methods.
    const availableMethods = methods.filter(m => m.available);

    return NextResponse.json({
      success: true,
      methods: availableMethods,
      allMethods: methods, // includes unavailable ones for debugging
    });
  } catch (err) {
    console.error('[available-methods] error:', err);
    return NextResponse.json(
      { success: false, error: 'فشل جلب طرق الدفع' },
      { status: 500 },
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
