# Retrospective receipt audit (report only)

For Gleem December 1–21, 2026, use the active branch and date-range filters
in daily Treasury then open Receipt Audit. A business-day-only selection remains
a business-day query; newly entered calendar dates deliberately clear previous
day/shift/cashier/payment filters. The API requires the daily Treasury grant, an
existing manager/accountant/admin evidence role, the branch report grant and a
fresh expected-branch token. Date ranges cap at 62 days and 5,000 incoming movements;
overflow is an explicit failure, never a truncated complete report.

The first view is today's recorded invoice-type / tenant category ID / mapped
employee state. It is not the old partners report or an archived December
snapshot. The second view uses current read-only proof and the recorded
amount with no change to drawer or profit. Snapshot time, observed reporting
flag and proof availability are exposed; the export can be saved externally if
a durable snapshot is wanted. No trace is written by this report.

Transfers list the other cash ID only as evidence; the other leg isn't counted
in gross incoming even when date/method filters selected just the receipt.
Verified employee tips/funding use employee ledger reference IDs without any
personal or note field. Real incoming employee settlement uses its settlement ID
without disclosing an out-of-branch cash record. Explicit shop income and
nonrevenue categories use trusted tenant masters. Ordinary sales remain unchanged;
their exact invoice-cent allocation is in the existing reconciliation screen.
Unlinked historical deductions and unsupported employee, clearing or payment
hints remain review only. Repayment labels without an implemented established
proof extension are review only. Book-only payroll/settlement credits are not
cash movements and are outside this preview; partner overrides are untouched.
