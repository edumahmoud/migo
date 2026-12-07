import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import '@/lib/payment/providers/all';
import { getGatewayById, getGatewayCredentialsForUpdate, updateGatewayConfig } from '@/lib/payment';
import { getProviderSchema, mergeCredentialUpdate, validateRequiredCredentialFields } from '@/lib/payment/provider-schemas';
import { auditGatewayUpdated } from '@/lib/payment/audit';
import { logPaymentEvent } from '@/lib/payment/logger';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/admin/payment-gateways/[id]
 * Returns gateway metadata + decrypted CONFIGURATION (non-secret).
 * Does NOT return decrypted credentials.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  const { id } = await ctx.params;
  const gateway = await getGatewayById(id);

  if (!gateway) {
    return NextResponse.json({ success: false, error: 'البوابة غير موجودة' }, { status: 404 });
  }

  // Return metadata + configuration (non-secret) but strip credentials
  return NextResponse.json({
    success: true,
    gateway: {
      id: gateway.id,
      provider: gateway.provider,
      displayName: gateway.displayName,
      environment: gateway.environment,
      isEnabled: gateway.isEnabled,
      isDefault: gateway.isDefault,
      capabilities: gateway.capabilities,
      configuration: gateway.configuration, // non-secret (URLs, payment methods)
      // credentials: deliberately omitted
    },
  });
}

/**
 * PATCH /api/admin/payment-gateways/[id]
 * Updates gateway credentials and/or configuration.
 * Credentials are encrypted before storage.
 * If credentials fields are empty → keeps existing encrypted credentials.
 */
export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  const { id } = await ctx.params;

  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const credentials = body.credentials as Record<string, unknown> | undefined;
  const configuration = body.configuration as Record<string, unknown> | undefined;

  // Only update if at least one of credentials/configuration is provided
  // and not empty
  const hasCredentials = credentials && Object.keys(credentials).length > 0
    && Object.values(credentials).some(v => v !== '' && v !== undefined && v !== null);
  const hasConfiguration = configuration && Object.keys(configuration).length > 0;

  if (!hasCredentials && !hasConfiguration) {
    return NextResponse.json({ success: false, error: 'لا توجد بيانات للتحديث' }, { status: 400 });
  }

  // If credentials are provided, merge them onto what is already stored and
  // validate the RESULT. A partial update (say, only the public key) keeps
  // every other secret instead of overwriting the encrypted blob with it.
  let credentialsToSave: Record<string, unknown> | undefined;
  if (hasCredentials) {
    let existing: { provider: string; credentials: Record<string, unknown> } | null = null;
    try {
      existing = await getGatewayCredentialsForUpdate(id);
    } catch (err) {
      console.error('[payment-gateways] cannot read existing credentials:', err);
      return NextResponse.json(
        { success: false, error: 'تعذّر قراءة بيانات الدخول المحفوظة، فلم يتم أي تعديل' },
        { status: 409 },
      );
    }

    const schema = existing?.provider ? getProviderSchema(existing.provider) : null;
    const merged = mergeCredentialUpdate(existing?.credentials, credentials);

    if (schema) {
      const missingFields = validateRequiredCredentialFields(schema, merged);
      if (missingFields.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: `بيانات الدخول ناقصة، يجب تعبئة: ${missingFields.join('، ')}`,
          },
          { status: 400 },
        );
      }
    }

    credentialsToSave = merged;
  }

  try {
    await updateGatewayConfig(
      id,
      credentialsToSave,
      hasConfiguration ? configuration : undefined,
    );

    await auditGatewayUpdated(id, { credentials: !!hasCredentials, configuration: !!hasConfiguration }, authResult.user.id);

    logPaymentEvent({
      level: 'info',
      operation: 'gatewayManagement',
      success: true,
      message: `Gateway ${id} updated`,
    });

    return NextResponse.json({ success: true, message: 'تم تحديث البوابة بنجاح' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'فشل التحديث';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as DELETE, apiNotFound as OPTIONS };
