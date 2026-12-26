# Booking schedule Phase 1 design

Goal: separate a stable permanent weekly schedule from date-specific availability plans. Date-specific planning affects booking only, not payroll, attendance, cash, ledger, posted records or employee wages. Existing present-time emergency transfer behavior is not redefined.

## Slice A — Prevent accidental permanent schedule changes
- GET returns a single start-effective date snapshot of canonical persisted weekly rows, not a calendar of effective days. Retain the legacy effective calendar separately for display compatibility. Never guess missing baseline for an employee.
- Editors show exact saved intervals and booking eligibility, no inference from opening hours. Changes to effective date load a fresh baseline before edits; explicitly chosen changed weekdays only are persisted. The server rejects stale baseline snapshots. Preview must never cancel/reassign bookings automatically.
- Keep read-only historical evidence, and leave operational/payroll semantics intact. No live employee data correction or production deployment in this draft.

## Slice B — Booking-only daily plan contract
Create an authoritative, immutable versioned plan for employee + tenant + local date with an explicit list of windows (branch, date offset, start/end, bookability). A one-off open on a day off is a replacement plan; a closed date has no windows; a split date can contain windows at two branches. Validate strict chronological non-overlap, real time bounds, explicit interbranch gap >= configured travel time (existing recommendation 60 minutes). Resolve availability against the requested appointment interval/date, not wall clock. No new daily-pay inference. 
- Plan preview compares currently confirmed/held/in-progress bookings and exact occupied intervals across branches; rejects incompatible plans until manually resolved. Apply must revalidate under a transaction and lock or use a booking revision, not rely on preview. No cancellation side effect.
- Reuse existing canonical EffectiveWorkPlan/availability path only after audit of public roster, plan, check-slot, reservation and create plus internal appointment scheduler. Keep queue actual-presence and attendance readers on their existing paths. Build read/planning adapter separately from those paths; no partial publication. Booking creation still needs atomic cross-branch employee reservation check.
- One-off persistence, writer, signed routes, UI and booking readers are later steps and must be verified end-to-end with isolated SQL and browser fixture before release.

## Acceptance evidence required
1. Synthetic employee Mon–Sun 13:00–00:00, Wednesday effective override 17:00–01:00; edit Sunday and prove Wednesday baseline untouched, eligibility unchanged; date change reloads one baseline, stale draft blocked.
2. Planned split (Gleem 13:00–17:00, Camp Caesar 18:00–00:00) viewed before its date: show only correct appointment windows; reject 17:30, service straddling branch/gap, and overlapping windows; verify overnight local date handling.
3. Day-off exception visible only for its date; full transfer or closure does not change other dates or permanent schedule. Non-booking attendance/ledger/wages untouched.
4. Confirmed appointment conflict blocks save; retry/concurrency guards, tenant/branch scoped authorization, generic non-booking unaffected.
5. Existing queue current-time behavior and legacy payroll tests still green.

This draft intentionally does not assert Phase 1 is complete until 2–5 are verified through actual booking entry points; production data unchanged and publication held.
