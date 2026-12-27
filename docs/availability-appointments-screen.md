# Appointments screen (Operations) — backend

One place for every change to who works when, used by the appointments screen in `/operations`.
Everything below is off until its switch is set to `true`.

## Switches

| Switch | What it turns on | PR |
|---|---|---|
| `SPLIT_DAY_TRANSFER_PLANNING_ENABLED` | Booking follows a transfer's own hours (split day across two branches, planned ahead) | #899 |
| `SPLIT_DAY_TRAVEL_BUFFER_MINUTES` | Travel time kept free at the source branch (default 60) | #899 |
| `BRANCH_DAY_HOURS_ENABLED` | One date's branch hours (closed, late open, early close) limit booking | #902 |
| `APPOINTMENTS_PANEL_ENABLED` | `/api/operations/appointments` (day read, preview, apply, undo) | #903 |

## Migrations

| Migration | Table | Needed for |
|---|---|---|
| 056 `branch-day-hours` | `TblBranchExceptionalHours` | Branch closed / different hours for a date |
| 057 `appointment-change-log` | `TblAppointmentChangeLog` | Change record and undo |

Both are additive. Without them the readers skip the tables; apply refuses branch-day changes and writes no log.

## Commands

| Screen button | Command | Written as |
|---|---|---|
| مش جاي | `mark_out` (reason: absence / sick / leave) | `CLOSE_DAY` daily adjustment |
| جاي يوم إجازته / زوّد ساعات | `extra_work` (`useOwnHours` = barber's saved hours) | `ADD_WINDOW` |
| غيّر ساعات اليوم ده | `set_day_hours` | `REPLACE_WINDOWS` |
| هيتأخر | `late_start` | `REPLACE_WINDOWS` (current windows clipped) |
| هيمشي بدري | `early_leave` | `REPLACE_WINDOWS` (current windows clipped, after midnight read as the night after) |
| بريك / اقفل فترة | `block_time` (one or more periods) | `BLOCK_WINDOW` |
| الفرع | `branch_day` (closed, or open/close) | `TblBranchExceptionalHours` row |

Preview runs `buildEmployeeDayPlanFromInputs` on the change, the same builder booking and the queue use,
and lists bookings (04:00 to 04:00 operating day), active holds and today's queue tickets left outside
working time. Apply refuses when the preview token no longer matches, flags affected bookings in
`TblBookingActionRequired` for the existing follow-up drawer, and sends no customer message.

Who: cashiers change today, barber by barber; managers and admins everything, including undo.

Never written from here: legacy overrides (`TblEmpScheduleOverrides`), the old weekly table
(`TblEmpWorkSchedule`), attendance.

## Not built yet

- Adding a barber to a branch and ending a barber's last day (stays in HR for now).
- Whether "not coming today" should also mark attendance absent (owner decision; affects pay).
- The screen itself in `/operations`, and the plain-Arabic assistant box.
