# December Exam — live operations runbook

## Current production evidence (2026-12-01, Cairo)
- Campaign DECEMBER_EXAM_2026, tenant CASHER_BOOT, production DB last132. ACTIVE, starts 2026-11-30 21:23:55.569 UTC (approved early launch), ends 2026-12-31 22:00:00 UTC (Jan 1 midnight Cairo).
- User-provided server output: rates API returned 10/10/5/5 and friend tiers 20/45/75; both services active; homepage marker CUT SALON / DEC 2026 present; campaign page HTTP 200; invalid registration rejected HTTP 400. One transient HTTP 502 during restart recovered on subsequent checks.
- App-login preflight: hawai_app, campaign schema/payroll/treasury markers all 1. Production migrations 027–029 and finance patch previously verified. Dedicated no-collection method ID 1013; never use it as a regular payment method.
- On Dec 1 at 23:00 Cairo: 2 registrations, 2 self-declared students, 0 verified identities/students, 0 referrals, 0 redeemed invoices. Financial audit returned zero violations but audited zero invoices; this is NOT financial acceptance on production.
- User-provided cleanup output: no .december-launch.* directories, services active, root filesystem approximately 90 GB available, 54% used.
- Latest actual VPS staging POS smoke: [run 46191744162](https://github.com/tarek-saad-dev/casher/actions/runs/46191744162), success, last132_agent; positive payment, stale group quote rollback, two invoices, zero payment, no commission, transaction rollback, treasury trigger and method restoration. Printing, actual production payroll on campaign invoices and post-commit side effects remain unverified.
- DRVO training content prepared; applying it to the live assistant and verifying replies remain pending.

## Approved business rules
- Haircut/beard eligible service IDs 9,10,20,1047,1049 only; separate invoice for ineligible services. No stacking with other discounts. No technician commission on campaign invoices.
- First visit 10%, verified student 10%, active linked CUT CLUB 5%, at least two distinct eligible service IDs 5%; one/two/three or more qualifying friends 20/45/75%. Highest friend tier only, additive total capped at 100%.
- All branches share one redemption per canonical customer. Invited friends must be new across CUT, verified and complete a qualifying paid first visit. Registration, reservation and zero-payment visit alone do not confirm referral. Process friends first, then refresh inviter quote.
- Google review voluntary. Student verification in person; no card images or personal data in group chats. No OTP for campaign registration; CUT CLUB auth remains separate.

## Reception and POS (both branches)
1. Open /admin/offers/december and search exact phone/code (staff permission); resolve canonical customer, never duplicate a customer to bypass a mismatch.
2. Verify identity and student card in person. If duplicate phone, mismatch, missing record or unclear student evidence, escalate to manager; do not guess.
3. For a group, process invited friends' qualifying paid invoices first; confirm referral state, then re-quote inviter. Production group processing is sequential, NOT atomic across the group.
4. In /income/pos select verified customer, eligible services at catalog price, assigned barber. Apply December quote, review amount and collection before committing. No manual discount or ordinary payment allocation for a free invoice. Do not retry blindly after uncertain payment/commit; check invoice first.
5. Give receipt, check redemption and referral status. Do not cancel, edit or recreate campaign invoices to resolve discrepancies without administrator review.
6. If client loses session: staff-assisted in-person recovery rotates bearer session; deliver replacement privately. Never share session token/recovery link in logs or group chat.
7. Reception access is tenant-scoped roles (admin/super_admin/manager/cashier/receptionist with staff enabled); existing POS permissions still apply. Campaign config/lifecycle, analytics and recovery administration remain protected.

## Daily review / first actual transaction acceptance
- /admin/offers/december/analytics: registrations, verified customers/students, referral states, redemptions, gross/discount/net, branches. Registration-to-redemption is a campaign conversion proxy, not a count of all actual visits.
- /admin/offers/december/education: verified education data. No exporting personal information without authorized purpose.
- First positive paid invoice: compare quote and receipt to redemption, header subtotal/discount/net, PayDue=0, actual collection and treasury; check referral confirmation when eligible, header and line bonuses zero. Review target/commission exclusion in payroll, including monthly totals.
- First 100% invoice: special method 1013, no cash move, no payment allocations, zero payable, zero bonus; check actual receipt and post-commit effects. Do not create artificial production transactions to satisfy acceptance.
- Verify first valid invitation and participant session on mobile, including recovery only when genuinely required. Test assistant on representative questions after training; no fake customer records.
- Record only aggregate counts or authorized invoice reference in private ops records; never publish names, phones, tokens or screenshots with personal data. If no invoices exist, record NOT TESTED, not PASS.

## Incident / rollback
- /admin/offers/december/config: PAUSE with documented reason if incorrect discounts, duplicate redemption, incorrect treasury or commission, or exposure of private data. Pausing stops new registration and quotes; history retained. RESUME only after root cause fixed and readiness verified. END terminal. No direct SQL status overrides.
- If homepage or rates fails, verify campaign status/window and service health first. Keep existing customer data and financial records. Roll back only website publication flags if needed, with approved config rollback and health check. Do not restore a database just to undo a campaign setting.
- Current draft save handler hardcodes original dates; do not save an early-start draft after changing date. Active campaign config is locked. A future permanent fix should preserve existing draft dates with explicit validated schedule edits; not a live deployment requirement.
- No new dependencies (production may omit tsx/dotenv), unnecessary build/restart, persistent temporary files or full backup just for a status check. Use existing admin UI or read-only SQL audit; use least-privileged authorized credentials where possible. Verify recoverable offsite backup and dependencies before any retention cleanup.

## Before a future release (not instructions to disable the live campaign)
- Verify migration ledger, recoverable backup, release SHA, finance policy, role and tenant isolation, ingress limits, legacy referral flags, catalog, actual login/DB and readiness markers.
- Run disposable SQL tests, existing protected VPS staging smoke and both builds. Use synthetic data only on isolated staging, rollback, no outbound customer messaging. Check both legacy adapters, zero payment, treasury, stale quote, group ordering, concurrency, referral reversal, historical visits, phone normalization, student and Club states, pause.
- Do not equate staging success with production financial acceptance. Keep previous evidence below as historical context, not current release instructions.

## Historical staging evidence
- Run 46052873176: disposable migrations 027–029 and 4 domain tests passed; not full legacy schema.
- Run 46054616148: scoped migrations to last132_agent, six schema/ledger checks.
- Run 46054954065: positive/100% extracted adapter assertions and rollback passed, but job cancelled after markers. Superseded for smoke acceptance by successful run 46191744162.
