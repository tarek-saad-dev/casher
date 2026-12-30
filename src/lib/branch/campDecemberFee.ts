import 'server-only';
import {getPool,sql} from '@/lib/db';
import {CAMP_FEE_EFFECTIVE_FROM,CAMP_FEE_NOTE,campFeePhase} from './campDecemberFeePolicy';

const date=(v:unknown)=>v instanceof Date?v.toISOString().slice(0,10):String(v).slice(0,10);

/** Exact authoritative, locked checks, for the signed admin's tenant only. */
export const campFeeScopeSql=`
  SELECT l.LegacyBranchId AS BranchID,l.TenantId,b.BranchCode
  FROM dbo.Location l WITH (UPDLOCK,HOLDLOCK)
  INNER JOIN dbo.Tenant t WITH (UPDLOCK,HOLDLOCK) ON t.TenantId=l.TenantId AND t.Status=N'active'
  INNER JOIN dbo.TblBranch b WITH (UPDLOCK,HOLDLOCK) ON b.BranchID=l.LegacyBranchId AND b.IsActive=1
  WHERE l.LegacyBranchId IN (1,3) AND l.Status=N'active';
`;
export const campFeePeriodsSql=`
  SELECT ManagementFeeID,BranchID,FeePercent,EffectiveFrom,EffectiveTo,Notes
  FROM dbo.TblBranchPartnerManagementFee WITH (UPDLOCK,HOLDLOCK)
  WHERE BranchID IS NULL OR BranchID IN (1,3);
`;
export const campFeeInsertSql=`
  INSERT INTO dbo.TblBranchPartnerManagementFee
    (BranchID,FeePercent,EffectiveFrom,EffectiveTo,Notes,CreatedByUserID)
  OUTPUT INSERTED.ManagementFeeID
  VALUES (3,0,@effectiveFrom,NULL,@note,@actor);
`;

export async function campDecemberFee(input:{tenantId:string;userId:number;apply:boolean}){
  const db=await getPool();
  const tx=new sql.Transaction(db);
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const scope=await new sql.Request(tx).query(campFeeScopeSql);
    const rows=scope.recordset;
    if(rows.length!==2 || ![[1,'GLEEM'],[3,'CAMP_CAESAR']].every(([id,code])=>
      rows.some(r=>Number(r.BranchID)===id && String(r.BranchCode)===code
        && String(r.TenantId).toLowerCase()===input.tenantId.toLowerCase()))){
      await tx.rollback();
      return {status:'forbidden' as const};
    }
    const data=await new sql.Request(tx).query(campFeePeriodsSql);
    const phase=campFeePhase(data.recordset.map(r=>({branchId:r.BranchID==null?null:Number(r.BranchID),
      feePercent:Number(r.FeePercent),effectiveFrom:date(r.EffectiveFrom),
      effectiveTo:r.EffectiveTo==null?null:date(r.EffectiveTo),notes:r.Notes==null?null:String(r.Notes)})));
    if(phase==='conflict'){
      await tx.rollback();
      return {status:'conflict' as const};
    }
    if(phase==='applied'){
      await tx.commit();
      return {status:'applied' as const,managementFeeId:Number(data.recordset[0].ManagementFeeID)};
    }
    if(!input.apply){
      await tx.commit();
      return {status:'preview' as const};
    }
    // No update/delete of any old period, no NULL/global setting, no cash or ledger write.
    const result=await new sql.Request(tx).input('effectiveFrom',sql.Date,new Date(CAMP_FEE_EFFECTIVE_FROM+'T00:00:00Z'))
      .input('note',sql.NVarChar(250),CAMP_FEE_NOTE).input('actor',sql.Int,input.userId).query(campFeeInsertSql);
    const id=Number(result.recordset[0]?.ManagementFeeID);
    if(!Number.isSafeInteger(id)||id<=0) throw Error('Missing management fee record');
    await tx.commit();
    return {status:'applied' as const,managementFeeId:id};
  }catch(error){try{await tx.rollback();}catch{} throw error;}
}
