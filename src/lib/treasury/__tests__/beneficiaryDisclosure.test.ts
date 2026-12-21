import { expect, it } from 'vitest';
import { readTreasuryBeneficiary, type BeneficiaryProof, type BeneficiaryViewer } from '../beneficiaryDisclosure';

const viewer: BeneficiaryViewer = { tenantId: 'tenant-a', activeBranchId: 2, expectedBranchId: 2,
  treasuryReportAllowed: true, treasuryEvidenceAllowed: true, hrPageAllowed: true,
  reportGrantBranchIds: [1, 2] };
const scope = { tenantId: 'tenant-a', branchId: 2, receiptId: 100, amountCents: 5200 };
const proof: BeneficiaryProof = { kind: 'employee-cash-settlement', scope, employeeId: 10,
  sourceBranchId: 1, settlementId: 30, sourceCashId: 40, sourceLedgerId: 50, destLedgerId: 51 };
const person = { tenantId: 'tenant-a', employeeId: 10, displayName: '  Synthetic Person  ' };
const lookup = () => Promise.resolve(person);

it('returns only the display name and typed source, with no underlying identities or refs', async () => {
  expect(await readTreasuryBeneficiary(viewer, scope, [proof], lookup)).toEqual({
    kind: 'employee-cash-settlement', displayName: 'Synthetic Person',
  });
});

it('withholds names without HR, scoped treasury evidence, current branch or both explicit grants', async () => {
  const denied = [{ ...viewer, hrPageAllowed: false }, { ...viewer, treasuryReportAllowed: false },
    { ...viewer, treasuryEvidenceAllowed: false }, { ...viewer, expectedBranchId: 1 },
    { ...viewer, reportGrantBranchIds: [2] }, { ...viewer, reportGrantBranchIds: [1] },
    { ...viewer, tenantId: 'tenant-b' }];
  let reads = 0;
  for (const actor of denied) {
    expect(await readTreasuryBeneficiary(actor, scope, [proof], async () => { reads++; return person; })).toBeNull();
  }
  expect(reads).toEqual(0);
});

it('rejects missing, ambiguous, mismatched and header-only evidence before reading HR', async () => {
  const headerOnly = { ...proof, kind: 'origin-only' } as unknown as BeneficiaryProof;
  const invalid = [[], [proof, proof], [headerOnly], [{ ...proof, sourceCashId: 100 }],
    [{ ...proof, destLedgerId: 50 }], [{ ...proof, sourceBranchId: 2 }],
    [{ ...proof, scope: { ...scope, tenantId: 'tenant-b' } }],
    [{ ...proof, scope: { ...scope, branchId: 1 } }],
    [{ ...proof, scope: { ...scope, receiptId: 101 } }],
    [{ ...proof, scope: { ...scope, amountCents: 5201 } }]];
  let reads = 0;
  for (const proofs of invalid) {
    expect(await readTreasuryBeneficiary(viewer, scope, proofs, async () => { reads++; return person; })).toBeNull();
  }
  expect(reads).toEqual(0);
});

it('supports typed same-branch ledger credits without a second branch grant', async () => {
  const own = { ...viewer, reportGrantBranchIds: [2] };
  for (const kind of ['employee-tips', 'employee-funding'] as const) {
    expect(await readTreasuryBeneficiary(own, scope, [{ kind, scope, employeeId: 10, ledgerId: 52 }], lookup))
      .toEqual({ kind, displayName: 'Synthetic Person' });
  }
});

it('fails closed after HR read if the person drifts, name is unsafe or HR is unavailable', async () => {
  for (const invalid of [null, { ...person, tenantId: 'tenant-b' }, { ...person, employeeId: 11 },
    { ...person, displayName: ' ' }, { ...person, displayName: 'Wrong\u202eName' }]) {
    expect(await readTreasuryBeneficiary(viewer, scope, [proof], async () => invalid)).toBeNull();
  }
  expect(await readTreasuryBeneficiary(viewer, scope, [proof], async () => { throw new Error('HR unavailable'); })).toBeNull();
});
