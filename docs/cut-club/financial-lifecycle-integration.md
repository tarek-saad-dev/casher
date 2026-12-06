# CUT CLUB integrated financial lifecycle (disposable SQL only)

This draft combines #331 and #332 on their verified common base. Existing per-component CI remains intact; a new dedicated localhost SQL 2022 workflow installs both staging-only schemas and tests the actual purchase and claim transaction adapters together. No production migration, flag changes or deployment. The mocked session simulates a verified member; invoice rows are minimal synthetic fixtures, not the full POS payment HTTP flow. A passing run does not authorize real staging or production. Before release: integrate #329/#330, validate full authenticated POS payment paths against isolated staging, reconcile historical vouchers and reviewed service mappings, prepare reviewed production migrations and obtain separate approvals.

The purchase transaction now locks and revalidates the persisted session, tenant, access status and current linked phone before spending or replay and immediately before returning to commit. The new gate requires moderation schema (030); missing schema fails closed. Disposable financial fixtures model the required columns and test stale preflight state. This is not a substitute for deploying approved migration 030 or for actual authenticated POS acceptance.

## Current-main reconciliation (2026-12-04)
Preserve December checkout and mutation guards. Staging voucher claims and explicit December checkout cannot share an invoice; a staging voucher invoice does not earn an automatic December referral. Both guards run in the existing audited transaction. No production gate or SQL identity restriction was relaxed. Desktop staging input is retained; full mobile and authenticated POS payment acceptance remain required. No production migration or write authorization.

### Catalog price integrity
The claim transaction now requires the persisted original line price to match the active same-tenant `TblPro.SPrice1` exactly, with a catalog lock. Altered price (including one-piaster mismatch) rolls back the entire invoice and leaves the voucher active. This remains staging-only; no approval for production or zero-total checkout is implied.

### Purchase price consent (staging contract)
`POST /rewards/purchase` now requires `{itemId, idempotencyKey, expectedCoins}`. The expected amount expresses consent, never overrides server price. A changed catalog price aborts before any stock or wallet write. An existing idempotency key is replayable only with the original item and charged amount, even if the catalog price changes later. No website checkout is enabled; the production gate remains closed.

### Recovery after closing the storefront (staging foundation)
Read the most recent 20 committed commands for the current tenant/customer after locked session, moderation and phone validation, using the existing command table. No extra schema, persisted browser command, voucher secret or new financial write. An empty result does not prove an in-flight request failed. The HTTP/BFF and durable pending-intent recovery protocol remain separate release blockers; never start a replacement purchase automatically after a missing receipt.

### Committed history HTTP endpoint
`GET /api/public/cut-club/rewards/purchases` accepts no query parameters; trusted BFF key, stage flag and exact SQL login/database are required. Identity comes exclusively from the active session and is rechecked in the receipt transaction. No command retry or voucher reveal through this endpoint. Empty history is not proof of failure. Frontend must retain a separate pending-intent protocol before release.
