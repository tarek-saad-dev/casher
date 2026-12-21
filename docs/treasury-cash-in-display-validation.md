# Treasury cash-in display validation

This display-only draft builds on #625 (payment-method transfer proof), #628
(invoice-period comparison), and #629 (verified employee tip proof). It reuses
the exact tip verifier and does not change invoice, ledger or closing records.

The grouping is independent of the classified P&L flag, retains the exact
incoming cash total, and falls back to the original breakdown when its optional
proof fails. No ledger, invoice, closing record or report is written.
Unproved deduction offsets stay under review.

The diagnostic link to #630 is deferred: the current API combines a
receipt-date range with a business-day filter. A business-day-only selection
may include receipts after midnight on a different calendar date, and a guessed
same-date range can omit them. Only link the deployed diagnostic for an explicit
matching date/shift/cashier/branch scope, or add business-day-only support and
an overnight-receipt test before linking that mode.

Local arithmetic and role regression tests and synthetic manager/cashier
browser checks were run. The grouping itself has not had SQL Server staging
or production sign-in verification.
