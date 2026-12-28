# Booking offer events (2026-12-27)

Owner request: from the cashier's offers page, run an offer on chosen weekdays and/or a time of day,
and a percent offer on every service ("half price Tuesday 12 to 4").

## Pieces
- Migration `058-booking-offer-events`: `BookingOffer.DaysMask` (bit 0 = Sunday), `StartMinute`,
  `EndMinute` (Cairo, end exclusive); `TargetProID` nullable for PERCENT only. Additive, backup first.
- Switch `BOOKING_OFFER_EVENTS_ENABLED` (`booking-pricing-switch.yml` events-on / events-off). Off: the new
  columns are never read, the admin page hides the event fields, existing offers price as before.
- Judged at the visit time by the shared engine: website member quote (`at` = chosen slot), POS booking
  handoff (booking start). The public offers answer lists `events` for the next 14 days; the website marks
  slots inside one and prices the visitor total at the chosen slot.

## Order
1. Website release that understands `events` (cut-salon-rtl-booking #201).
2. PLAN, BACKUP, APPLY 058 through migration control (owner's yes for the exact migration).
3. `booking-pricing-switch.yml` action `events-on`; check the admin page and the offers answer.

Rollback: `events-off`. Rows stay; nothing is deleted.
