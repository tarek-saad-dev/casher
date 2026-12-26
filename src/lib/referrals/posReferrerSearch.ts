import 'server-only';
import {getPool,sql} from '@/lib/db';
import {normalizeReferralCustomerCode} from './referralPreviewPolicy';
import {activateCustomerReferralCodeInSale} from './referralCodeActivation.service';

/**
 * Lets the cashier find the friend who sent a new customer by phone or name, instead of typing a
 * 24-character code. Read only. Returns the friend's active code so the normal referral check runs.
 */
export type PosReferrerMatch={clientId:number;name:string;phoneLast4:string|null;code:string|null;
  /** No code yet but a fully paid visit: the cashier can issue their code on the spot. */
  canActivate:boolean};

export type ReferrerQuery={kind:'phone';digits:string}|{kind:'name';text:string};

/** A phone needs at least 8 digits (matched on the end of the number); a name at least 3 letters. */
export function parseReferrerQuery(raw:unknown):ReferrerQuery|null{
  if(typeof raw!=='string')return null;
  const q=raw.trim().slice(0,60);
  const compact=q.replace(/[\s\-+()]/g,'').replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if(/^[0-9]{8,15}$/.test(compact)){
    // Egyptian numbers: match the last 10 digits so 01xxxxxxxxx, 201xxxxxxxxx and +20 all work.
    return {kind:'phone',digits:compact.slice(-10)};
  }
  const text=q.replace(/[%_\[\]]/g,'').replace(/\s+/g,' ');
  if(/[0-9]/.test(text)||text.length<3)return null;
  return {kind:'name',text};
}

export function phoneLast4(mobile:unknown):string|null{
  if(typeof mobile!=='string')return null;
  const d=mobile.replace(/[^0-9]/g,'');
  return d.length>=4?d.slice(-4):null;
}

export async function searchPosReferrers(input:{tenantId:string;query:ReferrerQuery;excludeClientId:number|null}):Promise<PosReferrerMatch[]>{
  const req=(await getPool()).request()
    .input('tenant',sql.UniqueIdentifier,input.tenantId)
    .input('exclude',sql.Int,input.excludeClientId);
  let where:string;
  if(input.query.kind==='phone'){
    req.input('phone',sql.NVarChar(20),'%'+input.query.digits);
    where=`REPLACE(REPLACE(REPLACE(REPLACE(c.Mobile,N' ',N''),N'-',N''),N'+',N''),N'(',N'') LIKE @phone`;
  }else{
    req.input('start',sql.NVarChar(70),input.query.text+'%').input('word',sql.NVarChar(70),'% '+input.query.text+'%');
    where=`(c.Name LIKE @start OR c.Name LIKE @word)`;
  }
  const r=await req.query<{ClientID:number;Name:string|null;Mobile:string|null;Code:string|null;HasPaidVisit:number}>(`
    SELECT TOP (6) c.ClientID,c.Name,c.Mobile,rc.Code,
      CASE WHEN rc.Code IS NULL AND EXISTS(
        SELECT 1 FROM dbo.TblinvServHead h
        JOIN dbo.Location l ON l.LegacyBranchId=h.BranchID AND l.TenantId=c.TenantId
        WHERE h.ClientID=c.ClientID AND h.invType=N'مبيعات' AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal
          AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
      ) THEN 1 ELSE 0 END AS HasPaidVisit
    FROM dbo.TblClient c
    LEFT JOIN dbo.TblReferralCustomerCode rc ON rc.TenantId=c.TenantId AND rc.ReferrerClientID=c.ClientID
      AND rc.ActivatedAtUtc IS NOT NULL
    WHERE c.TenantId=@tenant AND (@exclude IS NULL OR c.ClientID<>@exclude) AND ${where}
    ORDER BY CASE WHEN rc.Code IS NULL THEN 1 ELSE 0 END, c.Name, c.ClientID
  `);
  return r.recordset.map((row:{ClientID:number;Name:string|null;Mobile:string|null;Code:string|null;HasPaidVisit:number})=>({
    clientId:Number(row.ClientID),
    name:String(row.Name||'عميل').slice(0,80),
    phoneLast4:phoneLast4(row.Mobile),
    code:normalizeReferralCustomerCode(row.Code),
    canActivate:!row.Code&&Number(row.HasPaidVisit)===1&&posReferrerActivationEnabled(),
  }));
}

export function posReferrerActivationEnabled():boolean{
  return process.env.CUT_CLUB_HISTORICAL_REFERRAL_ACTIVATION_ENABLED==='true';
}

export class PosReferrerActivationError extends Error{constructor(public code:'PAID_VISIT_REQUIRED'|'NOT_FOUND'){super(code);}}

/**
 * Issues the friend's own referral code when they have a fully paid visit but no code yet, the same
 * way the website's «طلّع كودي» does. Issues the code only: no claims, vouchers or money.
 */
export async function activatePosReferrerCode(input:{tenantId:string;referrerClientId:number}):Promise<string>{
  const tx=new sql.Transaction(await getPool());
  await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try{
    const row=await new sql.Request(tx)
      .input('tenant',sql.UniqueIdentifier,input.tenantId)
      .input('client',sql.Int,input.referrerClientId)
      .query<{ClientID:number;invID:number|null}>(`
        SELECT TOP(1) c.ClientID,h.invID FROM dbo.TblClient c WITH(UPDLOCK,HOLDLOCK)
        LEFT JOIN dbo.TblinvServHead h ON h.ClientID=c.ClientID AND h.invType=N'مبيعات'
          AND h.GrandTotal>0 AND h.Payment>=h.GrandTotal AND ISNULL(h.PayDue,0)<=0 AND ISNULL(h.isActive,N'no')=N'no'
          AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=h.BranchID AND l.TenantId=c.TenantId)
        WHERE c.TenantId=@tenant AND c.ClientID=@client
        ORDER BY h.invID DESC
      `);
    if(!row.recordset.length)throw new PosReferrerActivationError('NOT_FOUND');
    const invId=Number(row.recordset[0].invID);
    if(!Number.isSafeInteger(invId)||invId<=0)throw new PosReferrerActivationError('PAID_VISIT_REQUIRED');
    const code=normalizeReferralCustomerCode(await activateCustomerReferralCodeInSale(tx,{tenantId:input.tenantId,referrerClientId:input.referrerClientId,invId,invType:'مبيعات'}));
    if(!code)throw Error('REFERRAL_LEDGER_INCONSISTENT');
    await tx.commit();
    return code;
  }catch(e){await tx.rollback().catch(()=>null);throw e;}
}
