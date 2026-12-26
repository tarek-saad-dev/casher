// Empty synthetic fixture setup for sale writers that now require the durable
// ordinary-target queue. The actual shipped migrations create base tables.
// Apply only target-related branch ownership from the shipped Phase 1L migration;
// unrelated payroll/attendance tables are deliberately absent in these fixtures.
// No active target plans or credit rows are fabricated.
const fs = require('node:fs');

module.exports = async function seedNormalTargetQueueSchema({ batch, migrate }) {
  await batch("IF COL_LENGTH(N'dbo.TblinvServDetail',N'ID') IS NULL ALTER TABLE dbo.TblinvServDetail ADD ID int IDENTITY(1,1) NOT NULL UNIQUE;");
  await migrate('db/migrations/create-employee-target-recalc-requests.sql');
  await migrate('db/migrations/create-employee-daily-target-system.sql');
  await migrate('db/migrations/create-tbl-emp-branch-workday-close.sql');

  // These tables are empty. The production Phase 1L migration adds nullable
  // BranchID, backfills, adds FK and then makes it NOT NULL. On an empty fixture
  // the exact final NOT NULL + FK shape can be installed without a backfill.
  for (const table of ['TblEmpTargetRecalcRequest','TblEmpTargetPlan','TblEmpDailyTarget']) {
    await batch("IF EXISTS (SELECT 1 FROM dbo."+table+") THROW 51905,'Expected empty target fixture table',1; "+
      "ALTER TABLE dbo."+table+" ADD BranchID INT NOT NULL; "+
      "ALTER TABLE dbo."+table+" ADD CONSTRAINT FK_"+table+"_BranchID FOREIGN KEY (BranchID) REFERENCES dbo.TblBranch (BranchID);");
  }

  // Use the exact production target-related branch indexes, not weaker
  // fixture-specific equivalents. Fail clearly if the migration shape changes.
  const blocks=fs.readFileSync('db/migrations/add-employee-financial-branch-ownership.sql','utf8').split(/^GO\s*$/im);
  for (const index of [
    'UQ_TblEmpDailyTarget_Emp_Branch_WorkDate',
    'UX_TblEmpTargetRecalcRequest_Emp_Branch_WorkDate',
    'UX_TblEmpTargetPlan_Emp_Branch_EffectiveFrom',
  ]) {
    const matches=blocks.filter(block=>block.includes('CREATE UNIQUE NONCLUSTERED INDEX '+index));
    if (matches.length!==1) throw Error('Expected shipped branch ownership section '+index);
    await batch(matches[0]);
  }
  await batch("IF EXISTS(SELECT 1 FROM dbo.TblEmpTargetPlan) THROW 51906,'Unexpected active target plan in lifecycle-only fixture',1;");
};
