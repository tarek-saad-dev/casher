/**
 * Map one TblEmpTemporaryBranchTransfer row onto Booking V2 day layers.
 *
 * Planning off (default): legacy behaviour — any transfer away clears the source
 * for the whole day, a transfer in replaces the day with the transfer window.
 * Planning on (SPLIT_DAY_TRANSFER_PLANNING_ENABLED): a timed transfer away only
 * removes its own hours (plus travel buffer) from the source, and a transfer in
 * adds its hours on top of any weekly hours at the destination.
 */
import type { EffectiveDayLayerInputs } from '@/lib/booking/domain/EffectiveDay';
import {
  splitDayTransferPlanningEnabled,
  splitDayTravelBufferMinutes,
} from '@/lib/availability/splitDayTransferPlanning';

type Env = Record<string, string | undefined>;

export function applyTransferRowToDayLayers(
  layers: EffectiveDayLayerInputs,
  row: { isFromBranch: boolean; isToBranch: boolean; start: string | null; end: string | null },
  env: Env = process.env,
): void {
  const planning = splitDayTransferPlanningEnabled(env);
  if (row.isFromBranch) {
    if (planning && row.start) {
      layers.transferAwayRanges = [
        ...(layers.transferAwayRanges ?? []),
        { startHhmm: row.start, endHhmm: row.end },
      ];
      layers.transferAwayBufferMinutes = splitDayTravelBufferMinutes(env);
    } else {
      layers.assignmentDayRule = { kind: 'transferred_away' };
    }
  }
  if (row.isToBranch) {
    layers.assignmentDayRule = {
      kind: 'transferred_in',
      windows: row.start && row.end ? [{ startHhmm: row.start, endHhmm: row.end }] : [],
      ...(planning ? { mergeWithBaseline: true } : {}),
    };
  }
}
