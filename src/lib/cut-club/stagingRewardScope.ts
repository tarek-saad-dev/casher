import 'server-only';
import type {ConnectionPool,Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {cutClubTenant} from './memberOtp';
import type {RewardOwner} from './stagingRewardSettlement';

/** Same operator-approved CUT scope for prepare and spend; no browser IDs. */
export function approvedStageRewardScope():{tenant:string;branchId:number}|null{
  const tenant=cutClubTenant();
  if(tenant!=='413d433e-f36b-1410-8820-009ec495c7e1'||process.env.CUT_CLUB_AUTH_TENANT_CODE!=='CASHER_BOOT')return null;
  const branchId=Number(process.env.CUT_CLUB_STAGING_REWARD_BRANCH_ID);
  if(!Number.isSafeInteger(branchId)||branchId<1)return null;
  let approved:unknown;
  try{approved=JSON.parse(process.env.CUT_CLUB_STAGING_REWARD_APPROVED_BRANCHES_JSON||'');}catch{return null;}
  if(!Array.isArray(approved)||approved.length===0||approved.length>10||
    !approved.every(x=>typeof x==='string')||!approved.some(x=>x.toLowerCase()===tenant+':'+branchId))return null;
  return {tenant,branchId};
}
export async function verifyStageRewardOwnerBranch(pool:ConnectionPool,owner:RewardOwner,transaction?:Transaction):Promise<boolean>{
  const found=await (transaction?new sql.Request(transaction):pool.request())
    .input('tenant',sql.UniqueIdentifier,owner.tenantId)
    .input('clientId',sql.Int,owner.customerId)
    .input('branchId',sql.Int,owner.branchId)
    .query<{ClientID:number;BranchID:number}>(`
      SELECT TOP (2) c.ClientID,b.BranchID
      FROM dbo.TblClient c
      CROSS JOIN dbo.TblBranch b
      INNER JOIN dbo.Tenant t ON t.TenantId=c.TenantId
      WHERE c.ClientID=@clientId AND c.TenantId=@tenant
        AND t.Code='CASHER_BOOT' AND t.Status='active'
        AND b.BranchID=@branchId AND b.BranchName IN (N'جليم – سابا باشا',N'كامب شيزار')
    `);
  return found.recordset.length===1;
}
