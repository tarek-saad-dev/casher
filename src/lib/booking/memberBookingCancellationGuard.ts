/**
 * Internal candidate admission guard for customer-owned cancellation.
 * No mutations or DDL in this module. The canonical writer calls it within its transaction.
 */
import 'server-only';
import {CUT_CANONICAL_BRANCH_SCOPE_SQL} from '@/lib/booking/memberCutBranchScope';
import type { ConnectionPool, Transaction, Request as SqlRequest } from 'mssql';
import { getPool, sql } from '@/lib/db';
import { getCutClubSession, readCutClubSessionDevice } from '@/lib/cut-club/memberOtp';
import { bindMobileVariants, normalizePublicBookingPhone } from '@/lib/publicBookingHelpers';
import { tenantLocationBranchSql } from '@/lib/booking/publicBookingTenancy';
import { resolvePublicCancellationCutoff } from '@/lib/booking/publicBookingCancellationPolicy';
import type { PublicBookingErrorCode } from '@/lib/booking/publicBookingErrorCatalog';

export class MemberCancellationAdmissionError extends Error {
  constructor(public readonly code: PublicBookingErrorCode) {
    super(code);
    this.name = 'MemberCancellationAdmissionError';
  }
}

export type MemberCancellationBinding = Readonly<{
  sessionToken: string;
  accountId: string;
  tenantId: string;
  clientId: number;
  phone: string;
}>;
const ownerDenied = () => new MemberCancellationAdmissionError('BOOKING_NOT_FOUND_OR_UNAUTHORIZED');
const staffRequired = () => new MemberCancellationAdmissionError('BOOKING_CANCELLATION_REQUIRES_STAFF');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function bindMemberCancellation(token: unknown): Promise<MemberCancellationBinding> {
  if (typeof token !== 'string' || !token) throw ownerDenied();
  const member = await getCutClubSession(token);
  if (!member || member.linkStatus !== 'ACTIVE' || !member.legacyClientId ||
      !Number.isSafeInteger(member.legacyClientId) || member.legacyClientId <= 0) throw ownerDenied();
  const device = await readCutClubSessionDevice(token);
  if (!device || !same(device.accountId, member.accountId) || !/^201[0125]\d{8}$/.test(device.phoneNormalized)) throw ownerDenied();
  return Object.freeze({
    sessionToken: token, accountId: member.accountId, tenantId: member.tenantId,
    clientId: member.legacyClientId, phone: normalizePublicBookingPhone(device.phoneNormalized),
  });
}

/** Revalidate the *same* active link before claim/replay and inside the cancellation transaction. */
export async function assertMemberCancellationSession(binding: MemberCancellationBinding, tx?: Transaction): Promise<void> {
  const current = await getCutClubSession(binding.sessionToken, tx);
  if (!current || current.linkStatus !== 'ACTIVE' || current.legacyClientId !== binding.clientId ||
      !same(current.accountId, binding.accountId) || !same(current.tenantId, binding.tenantId)) throw ownerDenied();
}

// Fixed internal metadata only. No CREATE / ALTER / runtime migration.
const requiredColumns: Record<string, readonly string[]> = {
  'dbo.Bookings': [
    'BookingID','BookingCode','ClientID','BranchID','AssignedEmpID','Status','Source','Notes','BookingDate','StartTime','EndTime',
    'PublicWorkDate','PublicDayOffset','AbsoluteStartUtc','AbsoluteEndUtc','CancelledAt',
    'ConvertedInvID','ConvertedInvType','PublicCancelledAtUtc','PublicCancellationReasonCode',
    'PublicCancellationReasonText','PublicCancellationSource','PublicCancellationRequestID','UpdatedAt','CancelReason',
  ],
  'dbo.TblinvServHead': ['BranchID','ClientID','invDate','invType'],
  'dbo.TblBranch': ['BranchID','BranchCode','IsActive'],
  'dbo.TblClient': ['ClientID','TenantId','Mobile'],
  'dbo.Location': ['LegacyBranchId','TenantId','Status'],
  'dbo.BookingServices': ['BookingID','Price','Qty'],
  'dbo.TblClientInventory': ['UsedBookingID'],
  'dbo.BookingOfferRedemption': ['BookingID'],
  'dbo.TblBookingCashierHandoff': ['BookingID'],
  'dbo.TblBookingAddonTransferRequest': ['BookingID'],
  'dbo.TblBookingSlotClaim': ['BookingID','ClaimID','EmpID','BranchID','AbsoluteSlotStartUtc','ClaimType','HoldToken','ExpiresAtUtc'],
  'dbo.TblPublicBookingCancelRequest': [
    'CancelRequestID','IdempotencyKey','RequestFingerprint','BookingCode','Status','ResponseJson','LastErrorCode',
    'NotificationSent','CreatedAt','CompletedAt',
  ],
};
export async function assertInstalledMemberCancellationSchema(validatedPool?: ConnectionPool): Promise<void> {
  const pairs = Object.entries(requiredColumns).flatMap(([table, columns]) =>
    columns.map(column => "(N'" + table + "', N'" + column + "')")).join(',\n');
  const db = validatedPool ?? await getPool();
  const r = await db.request().query<{ Ready: number }>(`
    SELECT CASE WHEN NOT EXISTS (
      SELECT 1 FROM (VALUES ${pairs}) required(TableName, ColumnName)
      WHERE COL_LENGTH(required.TableName, required.ColumnName) IS NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM (VALUES
        (N'CancelRequestID',N'bigint',8,0),
        (N'IdempotencyKey',N'nvarchar',256,0),
        (N'RequestFingerprint',N'char',64,0),
        (N'BookingCode',N'nvarchar',64,0),
        (N'Status',N'nvarchar',48,0),
        (N'ResponseJson',N'nvarchar',-1,1),
        (N'LastErrorCode',N'nvarchar',128,1),
        (N'NotificationSent',N'bit',1,0),
        (N'CreatedAt',N'datetime2',NULL,0),
        (N'CompletedAt',N'datetime2',NULL,1)
      ) expected(ColumnName,TypeName,MaxLength,Nullable)
      WHERE NOT EXISTS (
        SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
        WHERE c.object_id=OBJECT_ID(N'dbo.TblPublicBookingCancelRequest',N'U')
          AND c.name=expected.ColumnName AND t.name=expected.TypeName
          AND (expected.MaxLength IS NULL OR c.max_length=expected.MaxLength)
          AND c.is_nullable=expected.Nullable
          AND (c.name<>N'CancelRequestID' OR c.is_identity=1)
      )
    ) AND EXISTS (
      SELECT 1
      FROM sys.indexes i
      JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
      JOIN sys.columns c ON c.object_id=ic.object_id AND c.column_id=ic.column_id
      WHERE i.object_id=OBJECT_ID(N'dbo.TblPublicBookingCancelRequest',N'U')
        AND i.is_unique=1 AND i.is_disabled=0 AND i.has_filter=0 AND ic.key_ordinal=1 AND c.name=N'IdempotencyKey'
        AND NOT EXISTS (
          SELECT 1 FROM sys.index_columns other
          WHERE other.object_id=i.object_id AND other.index_id=i.index_id AND other.key_ordinal>1
        )
    ) THEN 1 ELSE 0 END AS Ready
  `);
  if (r.recordset.length !== 1 || r.recordset[0].Ready !== 1) throw staffRequired();
}

type AdmissionRow = {
  BookingID: number;
  BookingCode?: string | null;
  ConvertedInvID: number | null;
  ConvertedInvType: string | null;
  Source: string | null;
  Notes: string | null;
  Status: string;
  PublicWorkDate: Date | string | null;
  PublicDayOffset: number | null;
  AbsoluteStartUtc: Date | string | null;
  AbsoluteEndUtc: Date | string | null;
  BookingDate: Date | string | null;
  StartTime: Date | string | null;
  EndTime: Date | string | null;
  PublicCancelledAtUtc: Date | string | null;
  HasSameDaySale:number;
  BranchMappings: number;
  OwnerCodeCount:number;
  HasHandoff: number;
  HasVoucher: number;
  HasOffer: number;
  HasAddonTransfer: number;
  UnsupportedLines: number;
};

function toYmd(raw:Date|string|null):string|null {
  if(raw instanceof Date)return Number.isFinite(raw.getTime())?raw.toISOString().slice(0,10):null;
  const date=String(raw??'').slice(0,10);return /^\d{4}-\d{2}-\d{2}$/.test(date)?date:null;
}
function toTime(raw:Date|string|null):string|null{
  if(raw instanceof Date)return Number.isFinite(raw.getTime())?raw.toISOString().slice(11,16):null;
  const time=String(raw??'').slice(0,5);return /^\d{2}:\d{2}$/.test(time)?time:null;
}
function localCairo(date:Date):{date:string;time:string}|null{
  if(!Number.isFinite(date.getTime()))return null;
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const p=(k:string)=>parts.find(x=>x.type===k)?.value??'';
  return {date:p('year')+'-'+p('month')+'-'+p('day'),time:p('hour')+':'+p('minute')};
}
export function coherentMemberCancellationInterval(row:Pick<AdmissionRow,'Status'|'PublicWorkDate'|'PublicDayOffset'|'AbsoluteStartUtc'|'AbsoluteEndUtc'|'BookingDate'|'StartTime'|'EndTime'>):boolean{
  // Legacy reschedules may have retained absolute timestamps; require coherent current wall-clock evidence.
  if(row.Status.toLowerCase()==='rescheduled')return false;
  if(row.PublicDayOffset!==0 && row.PublicDayOffset!==1)return false;
  const work=toYmd(row.PublicWorkDate),book=toYmd(row.BookingDate);
  if(!work||!book||!row.AbsoluteStartUtc||!row.AbsoluteEndUtc)return false;
  const start=new Date(row.AbsoluteStartUtc),end=new Date(row.AbsoluteEndUtc);
  const nominal=new Date(work+'T00:00:00Z');if(!Number.isFinite(nominal.getTime()))return false;
  nominal.setUTCDate(nominal.getUTCDate()+row.PublicDayOffset);
  const calendar=nominal.toISOString().slice(0,10),s=localCairo(start),e=localCairo(end);
  if(!s||!e||end.getTime()<=start.getTime()||end.getTime()-start.getTime()>86400000)return false;
  return book===calendar && s.date===calendar && s.time===toTime(row.StartTime) && e.time===toTime(row.EndTime);
}

/**
 * Same policy SQL for mutation and projection. Mutation locks the exact row;
 * projection is strictly read-only, with a bounded exact set of selectors.
 */
async function loadMemberCancellationRows(req:SqlRequest,binding:MemberCancellationBinding,selectorSql:string,locked:boolean):Promise<AdmissionRow[]>{
  req.input('tenantId',sql.UniqueIdentifier,binding.tenantId).input('clientId',sql.Int,binding.clientId);
  const mobile=bindMobileVariants(req,binding.phone,'c.Mobile');
  const r = await req.query<AdmissionRow>(`
    SELECT ${locked ? 'TOP (2)' : ''}
      b.BookingID,b.BookingCode,b.ConvertedInvID,b.ConvertedInvType,b.Source,b.Notes,b.Status,
      b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc,b.BookingDate,b.StartTime,b.EndTime,b.PublicCancelledAtUtc,
      CASE WHEN EXISTS(SELECT 1 FROM dbo.Bookings dup ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
        WHERE dup.BookingCode=b.BookingCode AND dup.ClientID=b.ClientID AND dup.BookingID<>b.BookingID AND ${tenantLocationBranchSql('dup.BranchID')}) THEN 2 ELSE 1 END AS OwnerCodeCount,
      CASE WHEN EXISTS(SELECT 1 FROM dbo.TblinvServHead ih ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''} WHERE ih.ClientID=b.ClientID AND ih.BranchID=b.BranchID AND ih.invType=N'مبيعات' AND ih.invDate>=b.BookingDate AND ih.invDate<DATEADD(DAY,1,b.BookingDate)) THEN 1 ELSE 0 END AS HasSameDaySale,
      (SELECT COUNT(*) FROM dbo.Location l ${locked ? 'WITH (HOLDLOCK)' : ''}
        WHERE l.LegacyBranchId=b.BranchID AND l.Status=N'active') AS BranchMappings,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.TblBookingCashierHandoff h ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
        WHERE h.BookingID=b.BookingID) THEN 1 ELSE 0 END AS HasHandoff,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.TblClientInventory v ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
        WHERE v.UsedBookingID=b.BookingID) THEN 1 ELSE 0 END AS HasVoucher,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.BookingOfferRedemption r ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
        WHERE r.BookingID=b.BookingID) THEN 1 ELSE 0 END AS HasOffer,
      CASE WHEN EXISTS (SELECT 1 FROM dbo.TblBookingAddonTransferRequest a ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
        WHERE a.BookingID=b.BookingID) THEN 1 ELSE 0 END AS HasAddonTransfer,
      CASE WHEN NOT EXISTS (SELECT 1 FROM dbo.BookingServices s ${locked ? 'WITH (HOLDLOCK)' : ''} WHERE s.BookingID=b.BookingID)
        OR EXISTS (SELECT 1 FROM dbo.BookingServices s ${locked ? 'WITH (HOLDLOCK)' : ''}
          WHERE s.BookingID=b.BookingID AND (s.Price IS NULL OR s.Price<=0 OR s.Qty IS NULL OR s.Qty<=0))
        THEN 1 ELSE 0 END AS UnsupportedLines
    FROM dbo.Bookings b ${locked ? 'WITH (UPDLOCK,HOLDLOCK)' : ''}
    INNER JOIN dbo.TblBranch br ${locked ? 'WITH (HOLDLOCK)' : ''} ON br.BranchID=b.BranchID
    INNER JOIN dbo.TblClient c ${locked ? 'WITH (HOLDLOCK)' : ''} ON c.ClientID=b.ClientID AND c.TenantId=@tenantId
    WHERE (${selectorSql}) AND b.ClientID=@clientId
      AND ${mobile.where} AND ${tenantLocationBranchSql('b.BranchID')} AND ${CUT_CANONICAL_BRANCH_SCOPE_SQL}
  `);
  return r.recordset;
}
function assertCancellationRow(row:AdmissionRow){
  if(row.BranchMappings!==1||row.OwnerCodeCount!==1)throw ownerDenied();
  if (row.ConvertedInvID !== null || row.ConvertedInvType !== null || row.HasSameDaySale !== 0) throw new MemberCancellationAdmissionError('BOOKING_HAS_PAYMENT');
  if ([row.HasHandoff,row.HasVoucher,row.HasOffer,row.HasAddonTransfer,row.UnsupportedLines].some(flag => flag !== 0) ||
      !['online','website','phone','whatsapp'].includes(String(row.Source ?? '').trim().toLowerCase()) ||
      (String(row.Notes ?? '').toLowerCase().includes('[groompackage]') || /\[SMOKE/i.test(String(row.Notes??'')))) throw staffRequired();
  if(row.PublicCancelledAtUtc!=null || !coherentMemberCancellationInterval(row)) throw staffRequired();
  const canonical = true;
  const cutoff = resolvePublicCancellationCutoff({
    statusRaw: row.Status, absoluteStartUtc: row.AbsoluteStartUtc, dateSource: canonical ? 'canonical' : 'ambiguous',
  });
  if (!cutoff.windowOpen) {
    if (cutoff.reason === 'window_closed') throw new MemberCancellationAdmissionError('BOOKING_CANCELLATION_WINDOW_CLOSED');
    throw staffRequired();
  }
}
export function memberCancellationCapabilityEnabled(env:Record<string,string|undefined>=process.env):boolean{
  return env.CUT_CLUB_MEMBER_CANCELLATION_ENABLED==='true';
}

/** Read-only advertisement. A positive result is a hint, never mutation authority. */
export async function readMemberCancellationCapabilities(binding:MemberCancellationBinding,selectors:readonly {bookingId:number;code:string}[],env:Record<string,string|undefined>=process.env):Promise<Set<number>>{
  const available=new Set<number>();
  if(!memberCancellationCapabilityEnabled(env)||!selectors.length||selectors.length>25)return available;
  // Internal IDs only, derived from exact signed listing; duplicate/invalid rows fail closed.
  const candidates=selectors.filter(s=>Number.isSafeInteger(s.bookingId)&&s.bookingId>0&&/^BK-[A-HJ-NP-Z2-9]{4,12}$/i.test(s.code)&&
    selectors.filter(other=>other.bookingId===s.bookingId).length===1 &&
    selectors.filter(other=>other.code.toUpperCase()===s.code.toUpperCase()).length===1);
  if(!candidates.length)return available;
  try{
    await assertMemberCancellationSession(binding);
    await assertInstalledMemberCancellationSchema();
    const req=(await getPool()).request();
    const where=candidates.map((s,i)=>{
      req.input('bookingId'+i,sql.Int,s.bookingId).input('code'+i,sql.NVarChar(32),s.code);
      return '(b.BookingID=@bookingId'+i+' AND b.BookingCode=@code'+i+')';
    }).join(' OR ');
    const rows=await loadMemberCancellationRows(req,binding,where,false);
    await assertMemberCancellationSession(binding);
    for(const s of candidates){
      const matched=rows.filter(row=>row.BookingID===s.bookingId && row.BookingCode===s.code);
      if(matched.length!==1 || rows.filter(row=>row.BookingID===s.bookingId).length!==1)continue;
      try{assertCancellationRow(matched[0]);available.add(s.bookingId);}catch{/* unavailable */}
    }
    return available;
  }catch{/* uninstalled schema, unavailable SQL or detached link never advertises actions */}
  return new Set<number>();
}

/** Execute ONLY inside the canonical cancellation SERIALIZABLE TX. */
export async function assertMemberCancellationAdmission(tx:Transaction,binding:MemberCancellationBinding,bookingId:number,code:string):Promise<void>{
  if(!Number.isSafeInteger(bookingId)||bookingId<=0)throw ownerDenied();
  await assertMemberCancellationSession(binding,tx);
  const req=new sql.Request(tx).input('bookingId',sql.Int,bookingId).input('code',sql.NVarChar(32),code);
  const rows=await loadMemberCancellationRows(req,binding,'b.BookingID=@bookingId AND b.BookingCode=@code',true);
  if(rows.length!==1||rows[0].BookingID!==bookingId)throw ownerDenied();
  assertCancellationRow(rows[0]);
}
