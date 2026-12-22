import { expect, it } from 'vitest';
import { netTreasuryMovementTotals, omitPairedTransferSource, resolveAdjustedTreasuryPresentation, scopedInternalTransferTotalsSql } from '../dailyPresentedTransfers';

it('removes balanced proof from the displayed movements, preserves net and never mutates close data', () => {
  const summary = { totalInflow: 270.91, totalOutflow: 100.90, grandNet: 170.01, cashNet: 15, transactionCount: 6, topPaymentMethod: 'cash' };
  const proof = netTreasuryMovementTotals(summary, { transferIn: 50, transferOut: 50 });
  expect(proof).toEqual({ totalInflow: 220.91, totalOutflow: 50.90, internalTransferAmount: 50 });
  expect(summary.totalInflow).toBe(270.91);
  expect(summary.cashNet).toBe(15);
  expect(netTreasuryMovementTotals(summary, { transferIn: 50, transferOut: 49.99 })).toBeUndefined();
  expect(netTreasuryMovementTotals(summary, { transferIn: 0, transferOut: 0 })).toBeUndefined();
  expect(netTreasuryMovementTotals(summary, { transferIn: 150, transferOut: 150 })).toBeUndefined();
});
it('removes only matching proof from presentation groups; keeps settlement and review visible', () => {
  const groups = [{ key:'internal-payment-transfers', amount:50 },
    { key:'employee-cash-settlements', amount:60 }, { key:'treasury-settlements', amount:20 }];
  expect(omitPairedTransferSource(groups, 50)).toEqual(groups.slice(1));
  expect(omitPairedTransferSource(groups, 49)).toBeUndefined();
  expect(groups).toHaveLength(3);
});
it('limits both legs to the same branch/date/cashier/day/shift set and uses canonical paired proof', () => {
  const query = scopedInternalTransferTotalsSql('cm.BranchID = @branchId AND sm.UserID = @userId');
  expect(query).toContain('cm.BranchID = @branchId AND sm.UserID = @userId');
  expect(query).toContain('FROM scoped peer WHERE peer.ID = internalTransfer.PeerCashMoveId');
  expect(query).toContain('linked.CashMoveId IN (cm.ID, transferPeer.ID)');
  expect(query).toContain('extra.TransferGroupKey');
});

it('falls back as one unit whenever raw or professional groups disagree with the matched proof', () => {
  const totals = { totalInflow: 100, totalOutflow: 10, internalTransferAmount: 50 };
  const raw = [{ key:'sales', amount:100 }, { key:'internal-payment-transfers', amount:50 }];
  const disagree = [{ key:'employee-funding', amount:1 }, { key:'internal-payment-transfers', amount:49 }];
  expect(resolveAdjustedTreasuryPresentation(totals, disagree)).toBeUndefined();
  expect(resolveAdjustedTreasuryPresentation(totals, raw, disagree)).toBeUndefined();
  expect(resolveAdjustedTreasuryPresentation(totals, raw, raw)).toEqual({
    totals, sources: raw.slice(0,1), professionalSources: raw.slice(0,1),
  });
  expect(raw).toHaveLength(2);
  expect(disagree).toHaveLength(2);
});
