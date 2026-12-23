import 'server-only';
import {getPool,sql} from '@/lib/db';
import {normalizeReferralCustomerCode} from './referralPreviewPolicy';

/** What the cashier may show a customer about their own permanent referral code. Read only. */
export type PosOwnReferralCode =
  | {status:'ACTIVE';code:string;successfulReferrals:number;whatsappTo:string|null}
  | {status:'NOT_YET';code:null;successfulReferrals:number;whatsappTo:string|null};

export function posOwnReferralCodeEnabled():boolean{
  return process.env.POS_REFERRAL_OWN_CODE_ENABLED==='true'&&process.env.CUT_CLUB_PERMANENT_REFERRALS_ENABLED==='true';
}

/** Egyptian mobile in the international form wa.me expects (201XXXXXXXXX), or null. */
export function whatsappNumber(mobile:unknown):string|null{
  if(typeof mobile!=='string')return null;
  const digits=mobile.replace(/[^0-9]/g,'');
  if(/^01[0125][0-9]{8}$/.test(digits))return '2'+digits;
  if(/^201[0125][0-9]{8}$/.test(digits))return digits;
  if(/^00201[0125][0-9]{8}$/.test(digits))return digits.slice(2);
  return null;
}

export async function readPosOwnReferralCode(input:{tenantId:string;clientId:number}):Promise<PosOwnReferralCode|null>{
  const found=await (await getPool()).request()
    .input('tenant',sql.UniqueIdentifier,input.tenantId)
    .input('client',sql.Int,input.clientId)
    .query<{Code:string|null;Mobile:string|null;SuccessfulReferrals:number}>(`
      SELECT TOP(2) r.Code, c.Mobile,
        (SELECT COUNT_BIG(*) FROM dbo.TblReferralVisitClaim x
          WHERE x.TenantId=c.TenantId AND x.ReferrerClientID=c.ClientID AND x.Status=N'APPLIED') AS SuccessfulReferrals
      FROM dbo.TblClient c
      LEFT JOIN dbo.TblReferralCustomerCode r ON r.TenantId=c.TenantId AND r.ReferrerClientID=c.ClientID
        AND r.ActivatedAtUtc IS NOT NULL
      WHERE c.TenantId=@tenant AND c.ClientID=@client;
    `);
  if(!found.recordset.length)return null;
  if(found.recordset.length!==1)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  const row=found.recordset[0];
  const successfulReferrals=Number(row.SuccessfulReferrals);
  if(!Number.isSafeInteger(successfulReferrals)||successfulReferrals<0)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  const whatsappTo=whatsappNumber(row.Mobile);
  if(row.Code===null)return {status:'NOT_YET',code:null,successfulReferrals,whatsappTo};
  const code=normalizeReferralCustomerCode(row.Code);
  if(!code)throw Error('REFERRAL_LEDGER_INCONSISTENT');
  return {status:'ACTIVE',code,successfulReferrals,whatsappTo};
}
