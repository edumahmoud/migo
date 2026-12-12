/**
 * The reference a teacher is shown for one settlement.
 *
 * A manual settlement carries the number the admin actually typed after making
 * the bank or wallet transfer (transfer_reference). The automatic path carries
 * the gateway's own reference (provider_reference). Our generated transaction
 * code (TX-YYYYMMDD-XXXX) is an internal id, so it is never presented as a
 * reference: a manual settlement with no transfer number shows nothing rather
 * than a code the teacher cannot match against their bank statement. Nothing is
 * invented for rows that have neither, and a payout our own id was used as a
 * stand-in for a missing gateway reference stays blank too.
 */
import { isGeneratedTransactionCode } from '@/lib/payment/utils';

export function teacherPayoutReference(row: {
  id?: string | null;
  status?: string | null;
  transfer_reference?: string | null;
  provider_reference?: string | null;
}): string | null {
  const transfer = (row.transfer_reference ?? '').trim();
  if (transfer) return transfer;
  const provider = (row.provider_reference ?? '').trim();
  if (!provider) return null;
  // Our own generated code is an internal id, never a reference.
  if (isGeneratedTransactionCode(provider)) return null;
  // Both payout adapters fall back to our own payout id when the gateway did
  // not return its own reference, so that value proves nothing about the
  // transfer and is not shown as one.
  if (row.id && provider === row.id) return null;
  // A gateway reference belongs to a transfer that actually went through. While
  // the payout is still pending or has failed there is no settlement reference.
  if (row.status && row.status !== 'completed') return null;
  return provider;
}
