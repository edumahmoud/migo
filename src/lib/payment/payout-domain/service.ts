/**
 * Payout Service — Phase 13 Step A
 *
 * Application/business-logic layer for the payout domain.
 * Orchestrates: repository + provider registry + domain validation.
 *
 * NEVER trusts client-supplied teacher_id/admin_id.
 * NEVER exposes provider-specific details.
 * NEVER leaks secrets in responses or logs.
 *
 * Phase 13 Hardening:
 *   - initiatePayout now enforces amount ≤ teacher's eligible balance.
 *   - initiatePayout now links ledger entries with the correct
 *     teacher_share (not the previous 0 placeholder that violated
 *     the v82 CHECK constraint `amount_settled > 0`).
 *   - processPayoutWebhook now resolves the payout directly via
 *     getPayoutByProviderReference — no redundant primary-key lookup.
 */

import {
  createPayout,
  getPayoutById,
  getPayoutByIdempotencyKey,
  getPayoutByProviderReference,
  getEligibleLedgerEntries,
  linkLedgerEntry,
  getPayoutLedgerEntries,
  updatePayoutStatus,
  getTeacherOpenDebitCents,
  claimPayoutForExecution,
  updatePayoutProviderReference,
  setPayoutFailure,
  writeAuditLog,
  type CreatePayoutInput,
} from './repository';
import { PayoutProviderRegistry } from './provider-registry';
import type { PayoutProvider, PayoutRequest, PayoutResult } from './provider';
import {
  isValidStatusTransition,
  canCancel,
  canRetry,
  isValidPayoutAmount,
  toPayoutMetadata,
  type PayoutRecord,
  type PayoutMetadata,
  type PayoutMethodSnapshot,
} from './types';
import {
  InvalidPayoutStateError,
  PayoutAlreadyCompletedError,
  PayoutCancelledError,
  PayoutExecutionRejectedError,
  ProviderUnavailableError,
  IdempotencyConflictError,
} from './errors';
import { resolvePayoutMethod } from '@/lib/payment/payout-methods-repository';
import { notifyUser } from '@/lib/notifications-service';
import { ensurePayoutProviders } from './registration';
import { buildMaskedSummaryForMethod } from '@/lib/payment/masking';

// ─── Initiate Payout ───
export async function initiatePayout(input: {
  teacherId: string;
  payoutMethodId: string;
  amount: number;
  currency: string;
  idempotencyKey: string;
  internalReference: string;
  initiatedBy: string;
  ledgerEntryIds?: string[]; // optional — if provided, link these entries
  /** Auto-payout: only an ACTIVE, admin-VERIFIED method may receive money. */
  requireVerifiedMethod?: boolean;
}): Promise<{ payoutId: string }> {
  // Validate amount
  if (!isValidPayoutAmount(input.amount)) {
    throw new PayoutExecutionRejectedError(`Invalid amount: ${input.amount}`);
  }

  // Check idempotency — if a payout with this key already exists, return it
  const existing = await getPayoutByIdempotencyKey(input.idempotencyKey);
  if (existing) {
    return { payoutId: existing.id };
  }

  // ── Fix #2: Enforce amount ≤ teacher's eligible balance ──
  //
  // Fetch all eligible (status='paid' AND unlinked) ledger entries
  // for this teacher. Filter by currency to match the payout currency
  // (the DB trigger also enforces currency consistency at link time,
  // but we filter here so the eligible balance reflects only entries
  // that can actually be linked to this payout).
  //
  // CONCURRENCY NOTE:
  //   The service-layer check is a sanity guard. The authoritative
  //   concurrency defense is at the DB layer:
  //     - UNIQUE(ledger_id) on teacher_payout_ledger_entries prevents
  //       the same ledger entry from being linked to two payouts.
  //     - check_payout_ledger_integrity() trigger takes an advisory
  //       xact_lock + FOR UPDATE on the parent payout row so that
  //       concurrent links for the same payout serialize.
  //     - protect_payout_immutability() trigger enforces
  //       SUM(linked) = amount at completion time.
  //   So even if two simultaneous payout-initiation requests both
  //   observe the same eligible balance and both pass this sanity
  //   check, the actual settlement cannot double-allocate any
  //   ledger entry — each entry is linkable to exactly one payout.
  const eligibleEntries = await getEligibleLedgerEntries(input.teacherId);
  const currencyMatchingEntries = eligibleEntries.filter(
    (e) => String(e.currency ?? 'EGP').toUpperCase() === input.currency.toUpperCase(),
  );
  const totalEligible = currencyMatchingEntries.reduce(
    (sum, e) => sum + Number(e.teacher_share),
    0,
  );
  if (totalEligible <= 0) {
    throw new PayoutExecutionRejectedError(
      'No eligible balance — teacher has no paid, unsettled ledger entries in this currency',
    );
  }

  // Open debits (gateway fees the teacher bore on refunds) come off the top:
  // the teacher can only be paid what is left after them.
  const openDebitCents = await getTeacherOpenDebitCents(input.teacherId, input.currency);
  const payable = Math.max(0, Math.round(totalEligible * 100) - openDebitCents);
  if (openDebitCents > 0 && payable <= 0) {
    throw new PayoutExecutionRejectedError(
      `Teacher's balance is fully consumed by ${(openDebitCents / 100).toFixed(2)} ${input.currency} of refund fees`,
    );
  }
  if (Math.round(input.amount * 100) > payable) {
    throw new PayoutExecutionRejectedError(
      openDebitCents > 0
        ? `Payout amount ${input.amount} exceeds the payable balance ${(payable / 100).toFixed(2)} ${input.currency}` +
            ` (eligible ${totalEligible.toFixed(2)} minus ${(openDebitCents / 100).toFixed(2)} of refund fees)`
        : `Payout amount ${input.amount} exceeds teacher's eligible balance ${totalEligible.toFixed(2)} ${input.currency}`,
    );
  }

  // ── Fix #3: Pre-resolve ledger entries (if provided) with their
  //    actual teacher_share, instead of passing 0 at link time. ──
  //
  // The v82 CHECK constraint requires `amount_settled > 0`. The
  // previous implementation passed 0 as a placeholder, which violated
  // the constraint and made the linking path unusable.
  //
  // We resolve each requested ledger entry from the eligible list:
  //   - Confirms the entry is eligible (paid + unlinked + owned by
  //     teacher + currency matches).
  //   - Gives us the actual teacher_share to pass as amount_settled.
  //   - Reuses the existing repository function — no new query path.
  //
  // The DB trigger check_payout_ledger_integrity() still enforces:
  //   - teacher_id ownership (link vs ledger vs payout)
  //   - currency consistency
  //   - amount_settled <= ledger.teacher_share
  //   - cumulative SUM <= payout.amount
  //   - payout.status = 'pending'
  // so even if the service-side resolution races with another
  // concurrent payout, the trigger is the authoritative gate.
  let entriesToLink: { id: string; teacherShare: number }[] = [];
  if (input.ledgerEntryIds && input.ledgerEntryIds.length > 0) {
    const eligibleById = new Map(
      currencyMatchingEntries.map((e) => [String(e.id), Number(e.teacher_share)] as const),
    );
    for (const ledgerId of input.ledgerEntryIds) {
      const share = eligibleById.get(ledgerId);
      if (share === undefined) {
        throw new PayoutExecutionRejectedError(
          `Ledger entry ${ledgerId} is not eligible for this teacher (not paid, already linked, currency mismatch, or not owned)`,
        );
      }
      entriesToLink.push({ id: ledgerId, teacherShare: share });
    }
  }

  // Resolve payout method to get snapshot info
  const method = await resolvePayoutMethod(input.payoutMethodId, input.teacherId);
  if (!method) {
    throw new PayoutExecutionRejectedError('Payout method not found or not owned by teacher');
  }
  if (input.requireVerifiedMethod) {
    if (!method.is_active) {
      throw new PayoutExecutionRejectedError('طريقة الاستلام غير مفعّلة');
    }
    if (!method.verified_at) {
      throw new PayoutExecutionRejectedError('طريقة الاستلام لم يتم توثيقها من الأدمن بعد');
    }
  }

  // Build create input with snapshot
  const createInput: CreatePayoutInput = {
    teacherId: input.teacherId,
    payoutMethodId: input.payoutMethodId,
    payoutMethodType: method.method_type as 'wallet' | 'bank_account' | 'bank_card' | 'instapay',
    payoutMethodDisplayLabel: method.display_label,
    payoutMethodMasked: method.details_masked,
    amount: input.amount,
    // The ledger this payout consumes is the amount plus whatever it withholds
    // to clear the teacher's open debts. `amount` stays the money that moves.
    withheldAmount: Math.min(openDebitCents, Math.round(totalEligible * 100)) / 100,
    currency: input.currency,
    idempotencyKey: input.idempotencyKey,
    internalReference: input.internalReference,
    initiatedBy: input.initiatedBy,
  };

  const result = await createPayout(createInput);

  // Link ledger entries if provided — using the REAL teacher_share
  // resolved above (Fix #3). The v82 CHECK constraint
  // (`amount_settled > 0`) is now satisfied because teacher_share is
  // always > 0 (validated by the financial_ledger schema).
  //
  // The DB trigger check_payout_ledger_integrity() enforces:
  //   - amount_settled <= ledger.teacher_share (we pass exactly the share)
  //   - cumulative SUM <= payout.amount (linking fails if it exceeds)
  // So if entriesToLink sums to > payout.amount, the trigger rejects
  // the offending insert and createPayout's INSERT is already
  // committed as 'pending' — the partial linkage failure surfaces
  // as an exception here. The admin can then cancel the payout.
  for (const entry of entriesToLink) {
    await linkLedgerEntry(
      result.id,
      entry.id,
      input.teacherId,
      entry.teacherShare,
      input.currency,
    );
  }

  return { payoutId: result.id };
}

// ─── Bridge: linked financial_ledger rows 'paid' → 'settled' ───
// Called whenever a payout reaches 'completed' (sync, webhook or status sync).
export async function settleLinkedLedger(payoutId: string): Promise<void> {
  try {
    const { supabaseServer } = await import('@/lib/supabase-server');
    const { data: linkedEntries } = await supabaseServer
      .from('teacher_payout_ledger_entries')
      .select('ledger_id')
      .eq('payout_id', payoutId);
    if (linkedEntries && linkedEntries.length > 0) {
      const ledgerIds = linkedEntries.map((e: { ledger_id: string }) => e.ledger_id);
      const { error: ledgerUpdateErr } = await supabaseServer
        .from('financial_ledger')
        .update({ status: 'settled', updated_at: new Date().toISOString() })
        .in('id', ledgerIds)
        .eq('status', 'paid');
      if (ledgerUpdateErr) {
        console.error('[payout-domain] failed to settle linked ledger entries', ledgerUpdateErr.message);
      }
    }
  } catch (err) {
    console.error('[payout-domain] bridge settle failed (non-critical)', err);
  }
}

// ─── Execute Payout ───
export async function executePayout(
  payoutId: string,
  actorId: string
): Promise<{ status: string; providerReference: string | null }> {
  const payout = await getPayoutById(payoutId);
  if (!payout) {
    throw new PayoutExecutionRejectedError('Payout not found');
  }

  // Validate state
  if (payout.status !== 'pending' && payout.status !== 'failed') {
    throw new InvalidPayoutStateError(payout.status, 'execute');
  }

  // If failed → retry: atomically move failed → pending first. If another
  // request already did, stop (never two concurrent executions).
  if (payout.status === 'failed') {
    if (!canRetry(payout.status)) {
      throw new InvalidPayoutStateError(payout.status, 'retry');
    }
    const reopened = await claimPayoutForExecution(payoutId, 'failed', 'pending');
    if (!reopened) throw new InvalidPayoutStateError('processing', 'execute');
    await writeAuditLog({
      payoutId,
      teacherId: payout.teacher_id,
      event: 'payout.created',
      actorId,
      details: { action: 'retry' },
    });
  }

  // Atomically claim pending → processing. Only ONE caller wins.
  const claimed = await claimPayoutForExecution(payoutId, 'pending', 'processing');
  if (!claimed) {
    throw new InvalidPayoutStateError('processing', 'execute');
  }
  await writeAuditLog({
    payoutId,
    teacherId: payout.teacher_id,
    event: 'payout.processing',
    actorId,
    details: {},
  });

  // Resolve provider (registers Paymob only when auto-payout is live)
  ensurePayoutProviders();
  let provider: PayoutProvider;
  try {
    provider = PayoutProviderRegistry.resolve(
      payout.payout_method_type,
      payout.currency,
    );
  } catch (err) {
    await setPayoutFailure(payoutId, 'No provider available for method/currency');
    throw new ProviderUnavailableError(payout.payout_method_type, payout.currency);
  }

  // Resolve the recipient (decrypted just in time). It must still match what
  // the admin confirmed: if the teacher changed the method after the payout
  // was created, the masked summary differs and we refuse to send.
  let recipient: Record<string, unknown> | undefined;
  if (payout.payout_method_id) {
    let resolved: Awaited<ReturnType<typeof resolvePayoutMethod>> = null;
    try {
      resolved = await resolvePayoutMethod(payout.payout_method_id, payout.teacher_id);
    } catch {
      resolved = null;
    }
    if (!resolved) {
      await setPayoutFailure(payoutId, 'Payout method not found or could not be decrypted');
      throw new PayoutExecutionRejectedError('Payout method not found or could not be decrypted');
    }
    const maskedNow = buildMaskedSummaryForMethod(
      resolved.method_type,
      resolved.details as unknown as Record<string, unknown>,
    );
    if (maskedNow !== payout.payout_method_masked) {
      await setPayoutFailure(payoutId, 'Payout method changed after the payout was created');
      throw new PayoutExecutionRejectedError(
        'طريقة الاستلام تغيّرت بعد إنشاء التحويل، لم يتم الإرسال. ابدأ تحويلاً جديداً وأكّد المستلم.',
      );
    }
    recipient = resolved.details as unknown as Record<string, unknown>;
  }

  // Construct provider request. `recipient` is transient (see provider.ts).
  const request: PayoutRequest = {
    recipient,
    payoutId: payout.id,
    internalReference: payout.internal_reference,
    teacherId: payout.teacher_id,
    amount: payout.amount,
    currency: payout.currency,
    methodType: payout.payout_method_type,
    methodDisplayLabel: payout.payout_method_display_label,
    methodMasked: payout.payout_method_masked,
    idempotencyKey: payout.idempotency_key,
  };

  // Execute
  let result: PayoutResult;
  try {
    result = await provider.executePayout(request);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Provider execution failed';
    await setPayoutFailure(payoutId, reason);
    await writeAuditLog({
      payoutId,
      teacherId: payout.teacher_id,
      event: 'payout.failed',
      actorId,
      details: { reason },
    });
    throw err;
  }

  // Normalize result
  if (result.status === 'completed') {
    if (result.providerReference) {
      await updatePayoutProviderReference(payoutId, result.providerReference);
    }
    await updatePayoutStatus(payoutId, 'completed');
    await writeAuditLog({
      payoutId,
      teacherId: payout.teacher_id,
      event: 'payout.completed',
      actorId,
      details: { provider_reference: result.providerReference },
    });

    await settleLinkedLedger(payoutId);

    // ── G6: Notify the teacher that their payout completed ──
    // Non-blocking, best-effort. Failures never affect the payout itself.
    notifyUser(
      payout.teacher_id,
      'payout',
      'تم تنفيذ دفعتك',
      `تم تنفيذ دفعتك بنجاح بمبلغ ${Number(payout.amount).toFixed(2)} ${payout.currency}.\nرقم التسوية: ${payout.internal_reference || payout.id}\nرمز العملية: ${result.providerReference || payout.internal_reference || payoutId.slice(0, 8)}.`,
      'financialManagement:history',
    ).catch((err) => {
      console.warn('[payout-domain] notifyUser failed (non-fatal):', err?.message || err);
    });
  } else if (result.status === 'accepted') {
    if (result.providerReference) {
      await updatePayoutProviderReference(payoutId, result.providerReference);
    }
    // Stay in 'processing' — accepted means async, waiting for webhook
  } else if (result.status === 'failed') {
    await setPayoutFailure(payoutId, result.failureMessage ?? 'Provider returned failed');
    await writeAuditLog({
      payoutId,
      teacherId: payout.teacher_id,
      event: 'payout.failed',
      actorId,
      details: { code: result.failureCode, message: result.failureMessage },
    });
  }

  return {
    status: result.status === 'completed' ? 'completed' : 'processing',
    providerReference: result.providerReference,
  };
}

// ─── Cancel Payout ───
export async function cancelPayout(
  payoutId: string,
  actorId: string
): Promise<void> {
  const payout = await getPayoutById(payoutId);
  if (!payout) {
    throw new PayoutExecutionRejectedError('Payout not found');
  }

  if (!canCancel(payout.status)) {
    throw new InvalidPayoutStateError(payout.status, 'cancel');
  }

  await updatePayoutStatus(payoutId, 'cancelled');
  await writeAuditLog({
    payoutId,
    teacherId: payout.teacher_id,
    event: 'payout.cancelled',
    actorId,
    details: {},
  });
}

// ─── Get Payout Details (Teacher-scoped) ───
export async function getPayoutDetails(
  payoutId: string,
  teacherId: string
): Promise<PayoutMetadata | null> {
  const payout = await getPayoutById(payoutId);
  if (!payout || payout.teacher_id !== teacherId) return null;

  const entries = await getPayoutLedgerEntries(payoutId);
  return toPayoutMetadata(payout, entries.length);
}

// ─── Get Payout Details (Admin — any teacher) ───
export async function getPayoutDetailsAdmin(
  payoutId: string
): Promise<{ payout: PayoutMetadata; ledgerEntries: any[] } | null> {
  const payout = await getPayoutById(payoutId);
  if (!payout) return null;

  const entries = await getPayoutLedgerEntries(payoutId);
  return {
    payout: toPayoutMetadata(payout, entries.length),
    ledgerEntries: entries,
  };
}

// ─── Get Eligible Balance for Teacher ───
export async function getEligibleBalance(
  teacherId: string
): Promise<{ totalEligible: number; entries: any[] }> {
  const entries = await getEligibleLedgerEntries(teacherId);
  const total = entries.reduce((sum, e) => sum + Number(e.teacher_share), 0);
  return { totalEligible: total, entries };
}

// ─── Process Webhook (idempotent) ───
//
// Fix #4: The webhook resolves the payout directly via
// getPayoutByProviderReference(providerReference). The previous
// implementation did a wasteful + semantically wrong first lookup via
// getPayoutById(input.providerReference) — which queried the `id`
// (primary-key UUID) column, not the `provider_reference` column.
// That first lookup returned null in 99% of cases (provider_reference
// is rarely a UUID), causing a guaranteed redundant second query.
//
// The webhook caller MUST verify the request signature at the route
// layer (see src/app/api/payout/webhook/route.ts). The service trusts
// the provider_reference + status only AFTER signature verification
// has succeeded at the route layer.
export async function processPayoutWebhook(input: {
  providerReference: string;
  status: 'completed' | 'failed';
  failureReason?: string;
}): Promise<{ processed: boolean; payoutId?: string }> {
  // Direct lookup by provider_reference — single query, no fallback.
  const found = await getPayoutByProviderReference(input.providerReference);
  if (!found) return { processed: false };

  // Idempotent — if already in the target state, don't reprocess
  if (found.status === input.status) return { processed: true, payoutId: found.id };
  if (found.status === 'completed' || found.status === 'cancelled') {
    return { processed: true, payoutId: found.id }; // terminal — skip
  }

  // Apply transition
  if (input.status === 'completed') {
    if (!isValidStatusTransition(found.status as any, 'completed')) {
      return { processed: false, payoutId: found.id };
    }
    await updatePayoutStatus(found.id, 'completed');
    await writeAuditLog({
      payoutId: found.id,
      teacherId: found.teacher_id,
      event: 'payout.completed',
      actorId: 'system_webhook',
      details: { provider_reference: input.providerReference },
    });
    await settleLinkedLedger(found.id);

    // ── G6: Notify teacher that their async payout completed via webhook ──
    notifyUser(
      found.teacher_id,
      'payout',
      'تم تنفيذ دفعتك',
      `تم تنفيذ دفعتك بنجاح بمبلغ ${Number(found.amount).toFixed(2)} ${found.currency}.\nرقم التسوية: ${found.internal_reference || found.id}\nرمز العملية: ${input.providerReference}.`,
      'financialManagement:history',
    ).catch((err) => {
      console.warn('[payout-domain:webhook] notifyUser failed (non-fatal):', err?.message || err);
    });
  } else if (input.status === 'failed') {
    await setPayoutFailure(found.id, input.failureReason ?? 'Webhook reported failure');
    await writeAuditLog({
      payoutId: found.id,
      teacherId: found.teacher_id,
      event: 'payout.failed',
      actorId: 'system_webhook',
      details: { reason: input.failureReason },
    });
  }

  return { processed: true, payoutId: found.id };
}


// ─── Status sync (authenticated lookup at the provider) ───
// Resolves payouts stuck in 'processing' (async bank transfers, or an
// ambiguous timeout) by asking the provider directly. The provider's
// authenticated answer is the only thing trusted, never a callback body.
//
// SAFETY: "provider has no record" never marks a payout failed (the
// lookup might simply be wrong). It is reported for a manual check.
export async function syncPayoutStatus(
  payoutId: string,
  actorId: string,
): Promise<{ status: string; note?: string }> {
  const payout = await getPayoutById(payoutId);
  if (!payout) throw new PayoutExecutionRejectedError('Payout not found');
  if (payout.status !== 'processing') return { status: payout.status };

  ensurePayoutProviders();
  let provider: PayoutProvider;
  try {
    provider = PayoutProviderRegistry.resolve(payout.payout_method_type, payout.currency);
  } catch {
    return { status: 'processing', note: 'provider_unavailable' };
  }

  if (!provider.queryPayoutStatus) return { status: 'processing', note: 'provider_cannot_lookup' };
  const result = await provider.queryPayoutStatus(payout.id);

  if (result.status === 'failed' && result.failureCode === 'NOT_FOUND') {
    return { status: 'processing', note: 'not_found_at_provider' };
  }
  if (result.status === 'completed') {
    if (result.providerReference && result.providerReference !== payout.provider_reference) {
      await updatePayoutProviderReference(payout.id, result.providerReference);
    }
    await updatePayoutStatus(payout.id, 'completed');
    await writeAuditLog({
      payoutId: payout.id,
      teacherId: payout.teacher_id,
      event: 'payout.completed',
      actorId,
      details: { provider_reference: result.providerReference, via: 'status_sync' },
    });
    await settleLinkedLedger(payout.id);
    notifyUser(
      payout.teacher_id,
      'payout',
      'تم تنفيذ دفعتك',
      `تم تنفيذ دفعتك بنجاح بمبلغ ${Number(payout.amount).toFixed(2)} ${payout.currency}.\nرقم التسوية: ${payout.internal_reference || payout.id}\nرمز العملية: ${result.providerReference || payout.internal_reference}.`,
      'financialManagement:history',
    ).catch(() => {});
    return { status: 'completed' };
  }
  if (result.status === 'failed') {
    await setPayoutFailure(payout.id, result.failureMessage ?? 'Provider reported failure');
    await writeAuditLog({
      payoutId: payout.id,
      teacherId: payout.teacher_id,
      event: 'payout.failed',
      actorId,
      details: { code: result.failureCode, message: result.failureMessage, via: 'status_sync' },
    });
    return { status: 'failed', note: result.failureMessage ?? undefined };
  }
  if (result.providerReference && result.providerReference !== payout.provider_reference) {
    await updatePayoutProviderReference(payout.id, result.providerReference);
  }
  return { status: 'processing' };
}

/** Sync every payout currently in 'processing' (callback fallback). */
export async function syncAllProcessingPayouts(actorId: string): Promise<number> {
  const { supabaseServer } = await import('@/lib/supabase-server');
  const { data } = await supabaseServer
    .from('teacher_payouts')
    .select('id')
    .eq('status', 'processing')
    .limit(20);
  let n = 0;
  for (const row of (data ?? []) as Array<{ id: string }>) {
    try {
      await syncPayoutStatus(row.id, actorId);
      n++;
    } catch {
      /* keep going */
    }
  }
  return n;
}
