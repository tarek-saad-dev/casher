-- 2026-12-25 owner-approved incident follow-up (applied by scripts/incident/widen-invoice-line-protype.ts).
-- Sale line writers store 'serv' / 'pro' since #816; production column was nvarchar(2).
ALTER TABLE dbo.TblinvServDetail ALTER COLUMN ProType nvarchar(20) NULL;
