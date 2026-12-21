import { liveCashMovePredicate } from './liveCashMoveSql';

/** Classified profit only. Never apply as a predicate to drawer queries. */
export function verifiedDeductionOffsetSql(enabled: boolean) {
  if (!enabled) return '0';
  return `CASE WHEN cm.invType = N'ايرادات' AND cm.inOut = N'in' AND cm.GrandTolal > 0
    AND ${liveCashMovePredicate('cm')}
    AND EXISTS (
      SELECT 1 FROM dbo.TreasuryDeductionOffsetLink link
      JOIN dbo.TreasuryDeductionOffsetLeg entered ON entered.LinkId=link.LinkId AND entered.CashMoveId=cm.ID AND entered.Leg=N'in'
      JOIN dbo.TreasuryDeductionOffsetLeg paired ON paired.LinkId=link.LinkId AND paired.CashMoveId=link.OutCashMoveId AND paired.Leg=N'out'
      JOIN dbo.Location loc ON loc.TenantId=link.TenantId AND loc.LegacyBranchId=link.BranchId
      JOIN dbo.TblCashMove expense ON expense.ID=paired.CashMoveId AND expense.BranchID=link.BranchId
      WHERE link.InCashMoveId=cm.ID AND link.BranchId=cm.BranchID AND cat.TenantId=link.TenantId
        AND cat.CatName=N'معادلة' AND cat.ExpINType=N'ايرادات'
        AND expense.invType=N'مصروفات' AND expense.inOut=N'out' AND ${liveCashMovePredicate('expense')}
        AND expense.invDate=cm.invDate AND expense.BusinessDayID=cm.BusinessDayID AND expense.ShiftMoveID=cm.ShiftMoveID
        AND expense.PaymentMethodID=cm.PaymentMethodID AND expense.GrandTolal=cm.GrandTolal
    ) THEN 1 ELSE 0 END`;
}
