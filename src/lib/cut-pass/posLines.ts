/**
 * CUT PASS at the cashier (pure): which invoice line a visit from the card goes on.
 * A visit takes one line of its own service, quantity 1, priced, with no discount yet and not
 * already taken by another visit. The line then becomes 100% off; the server checks the same rule.
 */
export type PassCartLine = Readonly<{ id: string; ProID: number; Qty: number; SPrice: number; Dis: number; DisVal: number }>;
export type ChosenPassUnit = Readonly<{ unitId: number; proId: number; lineId: string; name: string; passName: string }>;

export function findLineForPassUnit<T extends PassCartLine>(lines: readonly T[], proId: number, chosen: readonly ChosenPassUnit[]): T | undefined {
  const taken = new Set(chosen.map((c) => c.lineId));
  return lines.find((l) => l.ProID === proId && l.Qty === 1 && l.SPrice > 0 && l.Dis === 0 && l.DisVal === 0 && !taken.has(l.id));
}

/** Drops chosen visits whose line left the invoice or no longer sits at 100% off. */
export function keepValidChosen(lines: readonly PassCartLine[], chosen: readonly ChosenPassUnit[]): ChosenPassUnit[] {
  const byId = new Map(lines.map((l) => [l.id, l]));
  return chosen.filter((c) => {
    const l = byId.get(c.lineId);
    return !!l && l.ProID === c.proId && l.Qty === 1 && l.Dis === 100;
  });
}
