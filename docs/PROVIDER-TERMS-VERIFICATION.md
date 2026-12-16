# Provider and account terms verification

**Reviewed:** 12–16 December 2026
**Scope:** BlessedTexts managed SMS, Courtney Tech operator subscription billing, and Courtney Tech managed hotspot payments for SYNTHNET Desktop.

The owner requires each operator’s hotspot-customer payments to settle to that operator’s own M-Pesa account. The owner reports that Courtney Tech’s developer confirmed this can be done by adding multiple pay accounts and assigning each operator’s `payment_account_id`; the supplied dashboard screenshot shows multiple pay accounts under the merchant dashboard. Courtney Tech’s public API guide still does not document the multi-operator setup or its conditions. BlessedTexts does not publish the technical API contract needed to build its adapter.

## Product requirements already recorded

- Operators pay SYNTHNET for Courtney access at KSh 400 monthly or KSh 3,000 yearly; these are operator subscription prices, not hotspot package prices. CourtneyTech is the first operator-billing option in the local implementation; Paystack remains coded but disabled until separately enabled.
- Operators’ Wi-Fi customers continue buying hotspot packages through Courtney Tech, not Paystack.
- SYNTHNET intends to offer its BlessedTexts and Courtney Tech accounts as managed options. BYO provider settings remain a separate option.
- Courtney operator subscription fees are a distinct SYNTHNET service charge. For managed hotspot payments, the operator’s own M-Pesa account must receive that operator’s hotspot-customer payments. The SYNTHNET merchant destination for operator fees must never be substituted for an operator’s hotspot payout destination.
- SMS is charged per unit, but operator retail rates and the unit/volume accounting period are not settled. The owner’s stated BlessedTexts unit rates match the current public price page.
- `/isp` remains separate. Offline, Desktop must not start new managed transactions and may finish already-pending work within the agreed four-day policy.

## BlessedTexts: public evidence and remaining requirements

BlessedTexts publicly describes API keys for automated SMS, delivery reports, sender IDs, pay-as-you-use service, and a reseller portal. Its reseller offering includes a branded web app with client profiles, sender-ID assignment, client top-ups and reports. The pricing page currently lists KSh 0.45 per unit for 1–49,000 units, KSh 0.35 for 50,000–99,999, and KSh 0.33 for 100,000 or more. Its estimator says the unit price depends on the quantity being priced. It does not say whether multiple purchases accumulate for a volume tier, what accounting period applies, or whether the tiers are marginal or whole-order rates. A custom sender-ID service is listed separately at KSh 5,999 one-off; that does not establish the conditions or charges for the owner’s assigned free sender ID. [1]

The published page does not provide an endpoint, request/response schema, authentication header format, balance API, delivery-report API/callback, idempotency rules, rate limits, batch limits, failure classifications, or refund/credit behavior. It also does not say whether one ordinary API account may send messages on behalf of several independent operators, or whether SYNTHNET must buy/use the advertised reseller portal. [1]

Before implementing a BlessedTexts adapter, obtain its current API specification and written answers to the questions below:

1. May SYNTHNET’s one account/API key send messages for multiple independent hotspot operators and their customers? Is a reseller account or branded portal required? What agreement, KYC, or minimum-volume terms apply?
2. Provide the official endpoint documentation, authentication and key-rotation process, sandbox, send/status/balance interfaces, delivery callbacks, error codes, request limits, batch size, and idempotency/retry behavior.
3. Confirm how usage is counted: SMS units per recipient versus per message segment; treatment of GSM-7/Unicode multipart messages, invalid numbers, queued or rejected messages, retries, and undelivered messages.
4. Confirm whether the three price tiers are applied per top-up, per account volume, or per billing period; whether tiers apply to all units or incrementally; and how volume resets or carries over.
5. Confirm the owner’s assigned free sender ID may be used for centrally sent messages on behalf of multiple operators, and state any content, consent, opt-out, country, throughput, or sender-ID restrictions.
6. Confirm credit expiry, refunds/adjustments, tax or other charges, and the account-level support and outage process.

The sender ID may carry SYNTHNET’s brand rather than the local operator’s. The product should disclose that arrangement to operators and recipients if BlessedTexts confirms it is allowed.

## Courtney Tech: documented API behavior

Courtney Tech’s public website advertises Starter at no charge up to KES 50,000 per month, Business at 1.5% per transaction, and custom Enterprise pricing. It also advertises sandbox access and webhook-signature verification. [2]

The API guide says requests use both `X-API-Key` and `X-API-Secret`; it directs the merchant to `GET /api/v2/accounts` and to pass a returned `payment_account_id` to `POST /api/v2/stkpush`. The guide says the selected till/paybill account receives the payment directly and the Courtney wallet is a fee buffer, not the settlement destination. The STK request accepts phone and amount, an optional reference limited to 12 characters, and callback URLs. The guide lists customer outcomes as `pending`, `completed`, `cancelled`, or `failed`; status is queried with `POST /api/v2/status` using a checkout request ID. It recommends polling every five seconds for up to two minutes. [3]

The docs recommend deduplicating webhook processing by `data.transactionId` and describe callback event payloads. That is webhook-event deduplication, not a documented idempotency key for retrying `POST /v2/stkpush`. The guide also advises IP allowlisting and a quick HTTP 200 response. The public homepage claims webhook-signature verification, but the API guide does not specify the signature header, signing algorithm, secret lifecycle, or maintained source IP ranges. These details need a provider-confirmed contract. [2] [3]

The published prices and API guide appear inconsistent. The homepage lists 1.5% for Business, while the API guide describes a 2% platform fee, expressed as KES 1 per KES 50, and says Premium accounts pay no fee. The guide says STK push requires a Premium plan or enough wallet balance. The active plan, volume cap, wallet balance, and fee schedule for the owner’s account must be confirmed in the account dashboard or in writing by Courtney Tech. [2] [3]

The response field also needs confirmation before coding: the homepage example returns `checkoutRequestId`, while the API guide’s quick-start code reads `checkout_request_id`; the status endpoint example uses `checkout_request_id`. Ask Courtney Tech which field is actually returned for the production account. [2] [3]

## Courtney Tech: SYNTHNET operator subscription fee collection

The local operator-billing implementation is separate from the managed hotspot-customer transaction adapter. For an operator subscription, the server uses SYNTHNET’s dedicated `COURTNEY_OPERATOR_BILLING_ACCOUNT_ID`; it never reads the operator payout mapping. The account ID is stored with the reserved payment so an in-flight retry continues to target the original SYNTHNET destination. The prices are fixed server-side at KSh 400/month and KSh 3,000/year, with no client-supplied amount or destination. The STK reference is a 12-character alphanumeric code and the description is kept within the documented prompt limit.

The endpoint sends a single STK initiation and polls `POST /v2/status`; it does not depend on an undocumented Courtney webhook signature. It accepts the documented checkout-ID spelling variants and only fulfills after status is `completed` and the status response matches the stored checkout ID, transaction ID, fixed KES amount, SYNTHNET reference, and a valid receipt. Because the public API does not promise idempotency for STK initiation, a timeout or malformed success is preserved as an ambiguous recovery state and is never retried automatically. This is a safety measure, not proof that the initial request reached the provider.

The API guide states that an account requires Premium or sufficient wallet balance to cover the platform fee. Public materials conflict on fee details: the homepage advertises 1.5% for Business, while the API documentation says 2% (KES 1 per KES 50) and mentions Premium accounts with no per-transaction fee. Confirm the SYNTHNET account’s active plan, fee, wallet buffer, applicable limits, and whether operator subscription collections are supported under the owner’s permission before enabling `COURTNEY_OPERATOR_BILLING_ENABLED`. The code is disabled by default; the account ID, API key, and API secret are server-side only. No live initiation has been made.

## Courtney Tech: central account and funds routing

The API guide ties each STK request to a `payment_account_id` owned by the API account and says money goes directly to that selected till/paybill. The documented wallet covers platform fees; it does not hold customer receipts. [3]

The owner confirmed on 12 December 2026 that each operator’s own M-Pesa account must receive that operator’s hotspot-customer payments. SYNTHNET is the service provider, not the merchant for those hotspot sales. The owner reports direct confirmation from Courtney Tech’s developer that multiple pay accounts can be added and each operator’s `payment_account_id` used for settlement. The supplied dashboard screenshot shows multiple pay accounts. Written account terms and API documentation do not yet set out operator onboarding, beneficiary verification, central-platform permissions, or applicable limits. Do not route these customer payments to a SYNTHNET account as a fallback.

Ask Courtney Tech to confirm:

1. Confirm in writing that one SYNTHNET merchant/API account may initiate Wi-Fi package payments for multiple independent operators, with each operator’s own M-Pesa account selected as the beneficiary and the operator as merchant of record. State any platform, reseller, marketplace, KYC, or sub-merchant approval required.
2. Document operator beneficiary onboarding and ownership checks, how the associated `payment_account_id` is obtained and returned through the API, and any account count, transaction, or settlement limits.
3. The account’s exact plan, monthly volume cap, API entitlement, fee rate, wallet-buffer requirement, settlement timing, refunds, reversals, chargebacks, and reconciliation reports.
4. The stable response schema for STK initialization, the reference format/length, whether duplicate or retried initialization requests can create multiple STK prompts, and how to recover after a timeout before the checkout ID is received.
5. The signature verification scheme for every callback/webhook channel, the key rotation process, delivery retries, source IP ranges, event ordering, and which status source is authoritative for fulfillment.
6. How sandbox mode is selected for this specific account, which test payment account IDs are available, and how to prove that sandbox requests cannot send a live customer prompt or move funds.

The account’s API secret must remain server-side. Do not paste API keys or secrets into chat, Desktop configuration, or source control. Account-specific checks should use the provider’s documented sandbox only, after verifying the account is in sandbox mode.

## Decisions to resolve before enabling managed adapter

The owner requires hotspot-customer payments to settle to each operator’s own M-Pesa account and reports that Courtney Tech’s developer confirmed this setup is supported through multiple pay accounts and operator-specific IDs. Record this as owner-reported provider confirmation. Before live use, obtain written confirmation of central-use permission and the onboarding/verification process, then prove the mapping in Courtney’s sandbox. If the sandbox or written terms do not support the flow, keep the central adapter disabled and retain BYO behavior; do not substitute SYNTHNET as the recipient.

The owner must also obtain written central-use permission from each provider. Public marketing for a reseller product is not itself approval to share one ordinary API account across operators. A local managed Courtney adapter is now implemented behind a disabled-by-default server flag, with a distinct Desktop opt-in from BYO Courtney. This is not provider approval or production readiness: until written central-use permission and sandbox settlement validation arrive, keep the flag disabled and preserve BYO behavior. The BlessedTexts managed SMS adapter remains unimplemented pending its API contract and terms.

## References

[1]: https://blessedtexts.com/ "BlessedTexts official website and pricing"
[2]: https://courtneytech.xyz/ "Courtney Tech official website and pricing"
[3]: https://courtneytech.xyz/documentation "Courtney Tech official API documentation"
