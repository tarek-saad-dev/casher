# Product target, attribution and reporting — staged change

This draft is a **calculation/acceptance contract only**. It does not change
either POS writer, schema, employee ledger, product dashboard or partner
report. Do not backfill seller attribution or historical payments.

1. Explicit seller is an employee selected only for a proven product-only
   invoice, validated against the signed tenant and operational branch. The
   logged-in cashier stays audit-only. Existing mixed/unknown invoices are
   unchanged. Resolve product type on the server, reuse the reviewed
   company product-only predicate, and only credit the final net after the
   existing line and invoice discounts, never an estimate from price list or
   payment receipt. Business date defines payroll month.
2. Before integration, inspect actual checkout seams and ledger reason check
   constraints in a schema-only disposable DB. Both legacy and extracted
   checkout must call one transactional operation. A dedicated typed seller
   + revision relation must pin tenant/branch/type/id, current seller,
   final discounted net cents, posted ledger reference and immutable cost
   evidence. Unique command/revision/direction keys; same request must replay,
   not allocate another invoice or credit. Cancellation, correction, seller
   change and refund reverse the original typed credit then post at most one
   replacement in that same transaction. Preserve closed-period policy and
   historical expense snapshots. No auto payout.
3. Employee ledger: separate product_target earnings from daily target and
   partner profit inputs. Ordinary payout remains one withdrawal debit. A
   typed allocation joins the already-recorded payout and product target
   credit in the same tenant/branch/employee, with summed caps on both;
   duplicate commands do not create another allocation. Product target paid
   is the sum of verified active allocations only. No guess from notes,
   ordinary payout totals or unlinked historical target docs. Surface excess
   paid after a reversal separately for review.
4. Products dashboard (read-only): branch/month; top products by verified
   quantity and net allocated sale cents; top seller by explicit product-only
   net; separate earned/allocated paid/outstanding. COGS comes only from
   confirmed sale-time cost evidence for every line (e.g. historical stock
   allocation with supported costing policy), never current catalog cost.
   Gross vs net vs cash collections are distinct. Product profit is net sales
   minus complete historical COGS minus earned product targets, unavailable
   when cost proof is missing. Partner reports must exclude product revenue
   and product-target earnings/cost without rewriting payroll or overrides.

Release test matrix: same invoice numeric ID in different type/branch/tenant,
 cashier differs from seller, no seller, inactive/foreign seller, mixed
 invoice unchanged, multi-discount and cent edges, split payment/partial
 collection no double credit, replay/concurrency/rollback, seller edit/refund/
 void, ledger notice, ordinary withdrawals and overallocated correction,
 unknown COGS, unchanged controlled partner fixtures, and no migration/
 historical write without separate approval. Historical Gleem payouts of EGP
 250 remain evidence-only: resolve the two document numbers to live CashMove
 IDs and corresponding ledger debits, then confirm seller and invoice net
 from an authoritative source before any allocation.
