import { createHash } from 'node:crypto';

type DeductionPayload = { branchId: number; businessDayId: number; shiftId: number; date: string;
  employeeId: number; amountCents: number; methodId: number; notes: string };

export const parseDeductionRequestKey = (value: string | null) =>
  value && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : null;

export function deductionCommandHash(input: DeductionPayload): string {
  const ordered = [input.branchId, input.businessDayId, input.shiftId, input.date,
    input.employeeId, input.amountCents, input.methodId, input.notes];
  return createHash('sha256').update(JSON.stringify(ordered), 'utf8').digest('hex');
}
