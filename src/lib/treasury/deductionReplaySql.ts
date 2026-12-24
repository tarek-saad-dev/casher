/** Lock the tenant/request key (including a missing key) before posting. */
export const DEDUCTION_REPLAY_SQL = `
  SELECT l.CommandHash, l.BranchId, l.OutCashMoveId, o.invID AS ExpenseInvId, i.invID AS IncomeInvId,
            CONVERT(char(10), i.invDate, 23) AS ReceiptDate, i.invTime AS ReceiptTime
            FROM dbo.TreasuryDeductionOffsetLink l WITH (UPDLOCK,HOLDLOCK)
            JOIN dbo.TblCashMove o ON o.ID=l.OutCashMoveId AND o.BranchID=l.BranchId
            JOIN dbo.TblCashMove i ON i.ID=l.InCashMoveId AND i.BranchID=l.BranchId
            WHERE l.TenantId=@tenantId AND l.RequestKey=@requestKey;
`;
