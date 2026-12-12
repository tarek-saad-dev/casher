import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {DraftError} from './programDraftContract';

/** Shared read-only arithmetic. The caller must establish tenant ownership
 * and hold the owner lock in its own transaction before calling. */
function units(raw:unknown){
 const n=Number(raw);
 if(raw==null||!Number.isSafeInteger(n)||n<0)throw new DraftError('CREDIT_LEDGER_INVALID',409);
 return n;
}
export async function readReferralCreditTotals(tx:Transaction,tenantId:string,clientId:number){
 const r=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,tenantId).input('client',sql.Int,clientId).query(`
  SELECT
   (SELECT COALESCE(SUM(AwardUnits),0) FROM dbo.ReferralProgramAllocation WITH(HOLDLOCK)
    WHERE TenantId=@tenant AND ReferrerClientID=@client AND RewardUnit=N'CREDIT_MINOR') AS Earned,
   (SELECT COALESCE(SUM(s.AmountMinor),0) FROM dbo.ReferralProgramCreditSpend s WITH(HOLDLOCK)
    WHERE s.TenantId=@tenant AND s.ClientID=@client AND NOT EXISTS(
      SELECT 1 FROM dbo.ReferralProgramCreditRestoration r WITH(HOLDLOCK)
      WHERE r.TenantId=s.TenantId AND r.InvoiceID=s.InvoiceID)) AS Spent;`);
 if(r.recordset.length!==1)throw new DraftError('CREDIT_LEDGER_INVALID',409);
 const earnedMinor=units(r.recordset[0]?.Earned),spentMinor=units(r.recordset[0]?.Spent);
 if(spentMinor>earnedMinor)throw new DraftError('CREDIT_LEDGER_INVALID',409);
 return {earnedMinor,spentMinor,availableMinor:earnedMinor-spentMinor};
}
