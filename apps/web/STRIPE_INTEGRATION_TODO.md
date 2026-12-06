# Stripe integration TODO

## Values to Replace

None. The existing Checkout Session call in [src/lib/stripe-core.ts](src/lib/stripe-core.ts) (`buildCheckoutParams`, called from [src/lib/stripe-payments.ts](src/lib/stripe-payments.ts)) already uses real values:

| Field | Current Value | Note |
|-------|--------------|------|
| mode | payment | Correct: a wallet top-up is a one-time charge. |
| success_url | `{AUTH_URL}/wallet?topup=success&payment=...` | Real page, kept. |
| cancel_url | `{AUTH_URL}/wallet?topup=cancelled&payment=...` | Real page, kept. |
| line_items | inline `price_data` (USD, amount chosen by the customer) | Real, kept. No Price ID needed. |

## Configured Parameters

These parameters were configured in Checkout Studio and are already set correctly.

**Files containing these parameters:**
- [src/lib/stripe-core.ts](src/lib/stripe-core.ts)

| Parameter | Value |
|-----------|-------|
| ui_mode | hosted_page (stripe SDK 23.1.0) |
| billing_address_collection | auto |
| phone_number_collection | { enabled: false } |
| automatic_tax | { enabled: true } |
| allow_promotion_codes | false |
| submit_type | auto |
| integration_identifier | hosted_web_0001 |
| origin_context | web |

`payment_method_collection` (always) is not set, because it only applies to `mode: "subscription"`.

## Setup and next steps

1. **Stripe Tax:** `automatic_tax` only works once Stripe Tax is switched on and your origin address and tax registrations are set in the Dashboard (https://dashboard.stripe.com/settings/tax). Without that, Checkout returns an error. With tax on, the customer may pay more than the top-up amount; the wallet still credits `topupCents` from the metadata, so check that this is what you want.
2. **Environment variables** (see `.env.example`): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `AUTH_URL`.
3. **Webhook:** point it at `/api/webhooks/stripe` with the events listed in `.env.example`.
4. **No new files or routes** were added; flow is unchanged: wallet page, `createStripeTopup`, redirect to Stripe, webhook credits the wallet.
5. **Testing:** test mode keys, card `4242 4242 4242 4242`, any future date, any CVC. Declined: `4000 0000 0000 0002`.
6. **Next steps:** invoices and VAT (scenario S3f in `docs/SIMULATION-OPEN-DECISIONS.md`).

Resources: https://support.stripe.com and https://docs.stripe.com/mcp
