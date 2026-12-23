# Explicit same-money invoice reissue (design / isolated contract only)

This is **not enabled or wired to production**. A same-money reissue is different from a refund followed by recollection. The cashier must explicitly select “استبدال الفاتورة بدون رد المبلغ”; the original receipt remains the same money and same actual payment method.

## Required invariants

- Signed tenant, same branch, authorized original day and shift; no request-provided branch ownership. No closed-day rewrite. Require the original typed sale ID, exact full receipt and payment allocation; split/legacy ambiguous links fail closed.
- Fresh sale ID; archive old invoice version and exact original receipt/registry/stock/loyalty/target references. One live invoice version; never invent a payment or refund. No new cash row and no new actual payment.
- Lock the same day/shift as invoice writes and the exact original head/receipt/registry key under one serializable transaction. New sale allocation must be replay-safe.
- Attach original receipt ID and payment allocations to new typed sale ID. Preserve original collection date, time, cashier and payment-method balance. Immutable audit records old and new invoice numbers, old/new registry identity, original cash ID, actor, timestamp, reason and exact amount.
- For registered sales, change live registry identity only with proven original tenant, exact old key and CashMoveID; preserve original key/source/fingerprint in immutable correction evidence. The new refund path must resolve the same receipt under its new typed invoice identity. No duplicate live registry ownership.
- Suppress automatic cash posting for the new sale **only** through a reviewed, exact trigger contract that recognizes the new live sale registry link to the already-posted receipt. Never disable a whole production trigger, never create then silently delete a second receipt.
- Old version should not appear in revenue/partner/product/employee reports but remains visible in audit. Each stock adjustment, loyalty allocation and normal target recalculation must happen once; existing sale request replay cannot return a replaced version as if active.
- If any proof fails or old/new active count, total, receipt ID/payment balance, item count, registry or audit differs, rollback everything. Duplicate operation retries return existing verified replacement or a safe conflict, not another invoice.

## Current blocking facts

`InsCashMoveSales` is active for legacy sales; new header creation can produce a fresh receipt. Current Treasury registry keys encode invoice identity. Existing employee/product/company report queries do not consistently gate canceled version flags, so simply retaining a soft-voided header is not safe. Actual deployed trigger definition/hash and effective Treasury posting flag need exact schema verification; the disposable fixture below is only a proposed contract, not proof of the actual trigger. Split settlement, linked bookings, employee adjustments and special referral/loyalty awards need separate regression cases.

## Acceptance before implementation/feature enablement

1. Read actual trigger definition/hash and exact deployed schema through approved read-only source, never assume synthetic trigger matches production.
2. Implement a dedicated Treasury transfer-of-invoice-ownership command and signed new operation in both POS modes using one transaction. No alternate PUT/DELETE bypass.
3. Prove original and replacement receipt IDs, no cash append/delete, amount/method balances unchanged, canonical refund of the replacement works; historical original audit remains readable.
4. Prove old version excluded across all revenue, services, product, partner, payroll, close-day and receipt reports; prove normal stock/loyalty/target exactly once and no special-award double effects.
5. Real SQL fixtures for concurrent request replay, duplicate/cross-tenant/cross-branch/wrong amount, closed day/shift, late failure and rollback; independent source review and authorized test environment UI.
6. Only then enable. Until then ordinary same-money edit preserves collection, and explicit refund/recollection is separate. No heuristic replacement is SAFE.
