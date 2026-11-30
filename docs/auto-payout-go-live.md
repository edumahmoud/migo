# Auto-payout (Paymob Payouts): how it works and how to go live

Status: code is merged, the feature is OFF. Nothing here moves money until
all three of these are true: `AUTO_PAYOUT_FEATURE_ENABLED=true`, the
`PAYMOB_PAYOUT_*` credentials are set, and the teacher's auto-payout toggle is on.

## What happens on "Settle" for an auto-payout teacher
1. The server builds a preview: the teacher's share of all paid, unlinked
   ledger entries (already net of the platform commission), the default active
   payout method, and the recipient name.
2. The admin sees recipient name, masked method, gross, platform share, net,
   and must confirm. The server rejects a different name or amount.
3. The payout row is created with a deterministic idempotency key (same set of
   ledger entries = same payout) and the entries are linked to it.
4. The adapter asks Paymob whether the payout reference already exists. Only
   if not, it sends `POST /disburse/` (wallet: vodafone/etisalat/orange,
   bank: instant_bank). A timeout or 5xx is treated as "processing", never as
   failed, and is resolved by "Refresh status" or Paymob's callback.

## Supported methods
- Wallet: Vodafone, Etisalat, Orange (by number prefix). WE (015) is not supported.
- Bank account: instant bank transfer, minimum 112 EGP, bank code taken from the
  saved bank name (unknown bank = manual settlement).
- Not supported: bank card, InstaPay (manual settlement).

## Environment variables (Vercel, server only)
- `PAYMOB_PAYOUT_BASE_URL` (staging: `https://stagingpayouts.paymobsolutions.com/api/secure`)
- `PAYMOB_PAYOUT_CLIENT_ID`, `PAYMOB_PAYOUT_CLIENT_SECRET`
- `PAYMOB_PAYOUT_USERNAME`, `PAYMOB_PAYOUT_PASSWORD`
- `PAYOUT_WEBHOOK_SECRET` (32+ chars)
- `PAYMOB_PAYOUT_CUSTOMER_BEARS_FEES` (optional, default: platform pays Paymob fees)
- `AUTO_PAYOUT_FEATURE_ENABLED=true` (last)

Paymob callback URL (set in the Payouts dashboard):
`https://<site>/api/payout/paymob-callback?token=<PAYOUT_WEBHOOK_SECRET>`
The callback body is only a hint; the status always comes from an
authenticated lookup at Paymob.

## Go-live checklist
1. Activate Paymob Payouts on the account and get the OAuth credentials.
2. Staging first: set the staging base URL, run one tiny wallet transfer and
   one bank transfer to accounts you own, check "Refresh status".
3. Production credentials, callback URL, then the flag.
4. Enable the toggle for one teacher and do a small first transfer.

Verify on staging (not testable without Paymob credentials): the exact
inquiry endpoint behaviour for `client_reference_id`, and whether
`national_id` is required for wallets.

## Fully automatic mode (update)

There is no per-transfer confirmation. Safety lives on the payout method:
the teacher's default method must be active and admin-verified (the admin
presses "Verify" once and sees the account holder name; editing the details
resets verification). With the teacher toggle ON and the flag ON, the net
amount (teacher share after platform commission) is sent right after a
payment lands (post-payment trigger) or from the Settle click, with:

- idempotency (same ledger entries = same payout, never sent twice),
- audit log entries and a clear failed state with a Retry button,
- a per-transfer cap `PAYMOB_PAYOUT_AUTO_MAX_EGP` (default 10000 EGP);
  above it the balance is left for manual settlement.

Optional backup: ping `POST /api/payout/auto-sweep?token=<PAYOUT_WEBHOOK_SECRET>`
from any external scheduler. It is a no-op while the flag is off.
