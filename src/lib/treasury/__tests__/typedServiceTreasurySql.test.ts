import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { dailySaleProductTypeWithVerifiedCutServicesSql, dailyTreasuryIncomeSql } from '../dailyIncomeSql';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as {
  DatabaseSync: new (name: string) => {
    prepare(query: string): { get(...args: Array<string | number | null>): { kind: string | null } };
    close(): void;
  };
};
function sqlite(query: string): string {
  return query.replace(/\bN'/g, "'").replace(/\bISNULL\(/g, 'IFNULL(')
    .replace(/CONVERT\(date, '20261201', 112\)/g, "'2026-12-01'")
    .replace(/COLLATE Latin1_General_100_BIN2/g, 'COLLATE BINARY')
    .replace(/FROM \(VALUES([\s\S]+?)\) verified\(ProID, ProName\)/, (_all, values: string) => {
      const matches = [...values.matchAll(/\((\d+),\s*('(?:[^']|'')*')\)/g)];
      return 'FROM (' + matches.map((match, index) => 'SELECT ' + match[1] + (index === 0 ? ' AS ProID' : '') +
        ', ' + match[2] + (index === 0 ? ' AS ProName' : '')).join(' UNION ALL ') + ') verified';
    });
}
it('classifies any typed CUT service, exact audited Full Highlights, and preserves overrides/conflict safety', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const statement = db.prepare(sqlite('SELECT ' + dailySaleProductTypeWithVerifiedCutServicesSql() +
      ' AS kind FROM (SELECT ? ProType) d,(SELECT ? ProID,? ProName,? ProType) p,(SELECT ? CatType) cat,(SELECT ? Code) tenant,(SELECT ? LatestReceiptDate) scopedReceipt'));
    const kind = (detail: string|null, id: number, name: string, catalog: string|null, category: string|null, tenant='CASHER_BOOT', receipt='2026-12-23') =>
      statement.get(detail,id,name,catalog,category,tenant,receipt).kind;
    expect(kind(null,1057,'Full Highlights',null,null)).toBe('serv');
    expect(kind('unknown',8932,'Any new service',null,'service')).toBe('serv');
    expect(kind(null,8933,'Another service','services',null)).toBe('serv');
    expect(kind(null,8932,'Not proof',null,null)).toBeNull();
    expect(kind(null,1057,'Different item',null,null)).toBeNull();
    expect(kind(null,1057,'Full Highlights',null,null,'OTHER')).toBeNull();
    expect(kind(null,1057,'Full Highlights',null,null,'CASHER_BOOT','2026-11-30')).toBeNull();
    expect(kind('product',1057,'Full Highlights','serv','serv')).toBe('product');
    expect(kind('serv',1057,'Full Highlights','pro','pro')).toBe('serv');
    expect(kind('unknown',1057,'Full Highlights','pro',null)).toBe('unknown');
    expect(kind(null,8934,'Conflict','serv','pro')).toBeNull();
    expect(kind(null,8935,'Product','pro','pro')).toBe('pro');
    expect(kind('service',8935,'Historical',null,null)).toBe('serv');
  } finally { db.close(); }
});
it('retains signed tenant and exact branch-selected receipt scope', () => {
  const scope = 'cm.BranchID = @branchId AND cm.invDate >= @dateFrom';
  const sql = dailyTreasuryIncomeSql(scope);
  expect(sql).toContain('p.ProID = d.ProID AND p.TenantId = @tenantId');
  expect(sql).toContain('h.BranchID = @branchId');
  expect(sql).toContain("WHERE " + scope + " AND cm.inOut = N'in' AND cm.invID = h.invID AND cm.invType = h.invType");
});
