# Gateway fee posting, review draft

Do not deploy this design as a migration without the matching server rollout. The current local helpers do not change payment or payout behavior.

## Evidence

- Accept a callback fee only when the signature covers the exact scalar amount and its transaction identity and currency. Paymob’s standard signature does not sign the fee columns. Kashier’s documented sample does not sign fee scalars, and the current signature implementation does not authenticate the contents of its nested settlement object. Both observed formats require inquiry.
- Bind inquiry to the verified transaction, gateway configuration/environment, currency and gross charge. Use integer minor units. For Kashier, a verified detail envelope returned `body.order.feeTrxAmount` and `body.order.feeVatAmount` as decimal major units. In the sandbox sample, 500 + 70 piastres matched a 570-piastre difference. Do not use the list endpoint’s `feeTrxAmount` as the fee. A mismatch or missing component is unresolved, not an estimate. Paymob’s sandbox shows zeros; do not generalize these to a live nonzero fee or claim that VAT is included.
- If reliable provider evidence explicitly confirms the fee is not reported, retain the configured rule only as `configured_fallback`. A timeout, invalid field, wrong currency, mismatch or missing corroboration is not confirmation of absence. In those cases keep the financial posting pending, with its reason visible to finance.

## Transaction and queue boundary

1. At verified payment ingestion, durably record (gateway configuration ID, provider transaction ID, currency, gross in minor units, immutable sibling-order allocation inputs, initial verification timestamp) before acknowledging the event. An idempotent re-entry should reuse the existing job, not discard a partially processed callback. Routes that confirm redirect or retry pending orders must use this same boundary; a direct-enrollment fallback cannot insert a fee-bearing ledger entry without this boundary.
2. Confirm the payment and grant or keep student access atomically with creation of the queue record. Use an idempotent enrollment write for that payment reference so a retry never extends access twice. Keep fee queue state separate from proof of payment. Define queue states for awaiting evidence, ready to post, posted and manual review. Store only structured field evidence and reason codes, not raw payment or credential payloads.
3. In a separate atomic database transaction lock the fee job and target rows, validate the verified transaction against the expected order set, and check for any preexisting ledger row, settled payout or completed transfer. If any is historical, stop and surface a read-only reconciliation item; never update or replace its ledger or append a new fee event to it. Allocate the confirmed transaction fee once across all siblings, with exact minor-unit sums. Apply the snapshotted deducted fee share and existing commission formula; preserve source and exact evidence on the newly posted ledger. Keep the queue out of payout eligibility until all ledger entries are written.
4. Append the corresponding event with an idempotency key in the same database transaction. Do not rely on the optional, failure-swallowing trigger. Do not alter the global dual-write setting. Explicit provider zero is recorded as zero, not estimated; follow the existing event convention that a zero fee is not a charged amount.

## Rollout proof still required

- Check the live function body/signature and grants before drafting the database change. Inventory every paid path, including cron, single and combined checkout, fallback, and alternate provider/manual flows. Restrict the new posting path to provider-verified payments without changing manual/free-plan behavior.
- Scratch database with realistic fixtures: callback fee, inquiry fee, confirmed absence, conflicting evidence, timeout, duplicate/reordered callbacks, provider/environment collisions, queue worker retry, already-verified access, and no mutation of preexisting ledger/payout/transfer rows. Test both feature-off and feature-on during rollout.
- No historical repair in this change. The historical Kashier zero-fee transaction remains a read-only reconciliation item, without a replacement ledger entry or new charge.
