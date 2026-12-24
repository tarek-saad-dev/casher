/** UI-only projection: raw withdrawal ledger reasons, not reconciled cash nor profit. */
export function projectRecordedEmployeeWithdrawals(
  value: { advanceDebits: number; payoutDebits: number },
): { advance: number; payout: number; total: number } | null {
  const amounts = [value.advanceDebits, value.payoutDebits];
  if (amounts.some((amount) => typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0)) return null;
  const [advanceCents, payoutCents] = amounts.map((amount) => Math.round(amount * 100));
  if (!Number.isSafeInteger(advanceCents) || !Number.isSafeInteger(payoutCents) ||
      !Number.isSafeInteger(advanceCents + payoutCents) ||
      Math.abs(amounts[0] - advanceCents / 100) > 1e-6 ||
      Math.abs(amounts[1] - payoutCents / 100) > 1e-6) return null;
  return { advance: advanceCents / 100, payout: payoutCents / 100, total: (advanceCents + payoutCents) / 100 };
}

/** Navigation only: posting is still checked by the existing expense route. */
export function canOfferOrdinaryEmployeeExpense(input: {
  expensePageAllowed: boolean; ledgerLinked: boolean; hasOpenShift: boolean;
  selectedBranchId: number | null; operatingBranchId: number | null;
}): boolean {
  return input.expensePageAllowed && input.ledgerLinked && input.hasOpenShift
    && input.selectedBranchId !== null && input.selectedBranchId > 0
    && input.selectedBranchId === input.operatingBranchId;
}

export type ExpenseSubmissionAttempt = { signature: string; key: string };
/** Hold a retry token in the current form only. The server owns all posting and identity checks. */
export function getExpenseSubmissionAttempt(previous: ExpenseSubmissionAttempt | null, scopeAndPayload: readonly unknown[], makeKey: () => string): ExpenseSubmissionAttempt {
  const signature = JSON.stringify(scopeAndPayload);
  return previous?.signature === signature ? previous : { signature, key: makeKey() };
}

/** Net payroll only: not all account credits or the employee's actual balance. */
export function netEmployeeMonthDues(salary: number, exactTarget?: number, exactDeduction?: number): number | null {
  const credits = typeof exactTarget === 'number' && projectRecordedEmployeeWithdrawals({ advanceDebits: salary, payoutDebits: exactTarget });
  const debit = typeof exactDeduction === 'number' && projectRecordedEmployeeWithdrawals({ advanceDebits: exactDeduction, payoutDebits: 0 });
  if (!credits || !debit) return null;
  return (Math.round(credits.total * 100) - Math.round(debit.total * 100)) / 100;
}
