import { mapPublicBookingStatus } from '@/lib/booking/publicBookingStatus';
import { GROWTH_SCOPE_GUARD_SQL, GROWTH_EXCLUSIVE_OWNER_SQL } from './bookingGrowthSql';

import { MARKETING_SOURCES as sources, MARKETING_MEDIA as media, MARKETING_CAMPAIGNS as campaigns } from '@/lib/booking/marketingAttribution';

const sourceList = sources.map(s=>"N'"+s+"'").join(',');
const mediumList = media.map(s=>"N'"+s+"'").join(',');
const campaignList = campaigns.map(s=>"N'"+s+"'").join(',');

/** Previous complete calendar month by appointment date, not conversion/creation date. */
export function previousAppointmentMonth(now: Date, timeZone: string) {
  return appointmentMarketingMonth(null, now, timeZone)!;
}

/** Requested appointment month, or the previous complete calendar month. */
export function appointmentMarketingMonth(selected: string | null, now: Date, timeZone: string) {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit'}).formatToParts(now);
  const get=(key:string)=>Number(parts.find(p=>p.type===key)?.value);
  const currentYear = get('year'), currentMonth = get('month');
  const isoMonth = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;
  const current = isoMonth(currentYear, currentMonth);
  if (selected !== null && (!/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(selected) || selected > current)) return null;
  const [year, month] = selected?.split('-').map(Number) ?? [currentYear, currentMonth - 1];
  const start = Date.UTC(year, month - 1, 1);
  const end = Date.UTC(year, month, 1);
  const iso=(n:number)=>new Date(n).toISOString().slice(0,10);
  return {from:iso(start),through:iso(end-86400000),endExclusive:iso(end),timeZone,currentMonth:current};
}

/** Closed vocabulary imported from the authoritative #529 v1 contract.
 * Only aggregate fields returned; invalid JSON safely becomes an empty object.
 * The exact branch/tenant and date predicates match the existing Growth report.
 */
export const MONTHLY_MARKETING_SQL = `
${GROWTH_SCOPE_GUARD_SQL}
WITH Scoped AS (
 SELECT CASE WHEN b.Source COLLATE Latin1_General_100_BIN2=N'online' AND ISJSON(b.MarketingAttributionJson)=1
             THEN b.MarketingAttributionJson ELSE N'{}' END AS safeJson,
        CASE WHEN LOWER(LTRIM(RTRIM(b.Status))) IN (N'confirmed',N'pending',N'arrived',N'queued',N'in_service',N'in_progress',N'rescheduled',N'cancelled',N'canceled',N'completed',N'done',N'no_show',N'noshow',N'expired')
             THEN LOWER(LTRIM(RTRIM(b.Status))) ELSE N'unknown' END AS status,
        CASE WHEN b.ConvertedInvID>0 AND NULLIF(LTRIM(RTRIM(b.ConvertedInvType)),N'') IS NOT NULL THEN 1 ELSE 0 END AS linked
 FROM dbo.Bookings b
 WHERE b.BranchID=@branch AND b.BookingDate>=@from AND b.BookingDate<@end
 AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.TenantId=@tenant AND l.LegacyBranchId=b.BranchID AND l.Status=N'active')
 AND ${GROWTH_EXCLUSIVE_OWNER_SQL}
), Extracted AS (
 SELECT JSON_VALUE(safeJson,'$.version') AS version,
        JSON_VALUE(safeJson,'$.lastTouch.source') COLLATE Latin1_General_100_BIN2 AS rawSource,
        JSON_VALUE(safeJson,'$.lastTouch.medium') COLLATE Latin1_General_100_BIN2 AS rawMedium,
        JSON_VALUE(safeJson,'$.lastTouch.campaign') COLLATE Latin1_General_100_BIN2 AS rawCampaign,status,linked
 FROM Scoped
), Classified AS (
 SELECT CASE WHEN version=N'1' AND rawSource IN (${sourceList}) AND rawMedium IN (${mediumList})
             AND ((rawSource=N'direct' AND rawMedium=N'none') OR (rawSource<>N'direct' AND rawMedium<>N'none'))
             THEN rawSource ELSE N'unattributed' END AS source,
        rawMedium,rawCampaign,status,linked FROM Extracted
), Bounded AS (
 SELECT source,CASE WHEN source=N'unattributed' THEN N'unknown' ELSE rawMedium END AS medium,
        CASE WHEN source NOT IN (N'unattributed',N'direct') AND rawCampaign IN (${campaignList}) THEN rawCampaign ELSE N'none' END AS campaign,
        status,linked FROM Classified
)
SELECT source,medium,campaign,status,COUNT_BIG(*) AS count,SUM(CONVERT(bigint,linked)) AS linked
FROM Bounded GROUP BY source,medium,campaign,status;`;

type Row={source:unknown;medium:unknown;campaign:unknown;status:unknown;count:unknown;linked:unknown};
type Counts={bookings:number;confirmed:number;cancelled:number;completed:number;invoiceLinked:number};
export type MonthlyMarketingGroup=Counts&{source:string;medium:string;campaign:string};
const empty=():Counts=>({bookings:0,confirmed:0,cancelled:0,completed:0,invoiceLinked:0});
const safe=(v:unknown)=>{
  if(typeof v!=='number'&&typeof v!=='bigint'&&!(typeof v==='string'&&/^[0-9]+$/.test(v)))throw Error('invalid aggregate');
  const n=Number(v);if(!Number.isSafeInteger(n)||n<0)throw Error('invalid aggregate');return n;
};
function addCounts(target:Counts,status:ReturnType<typeof mapPublicBookingStatus>['status'],count:number,linked:number) {
  target.bookings=safe(target.bookings+count);
  target.invoiceLinked=safe(target.invoiceLinked+linked);
  if(status==='confirmed')target.confirmed=safe(target.confirmed+count);
  if(status==='cancelled')target.cancelled=safe(target.cancelled+count);
  if(status==='completed')target.completed=safe(target.completed+count);
}
export function summarizeMonthlyMarketing(rows:Row[]) {
  const totals=empty(),groups=new Map<string,MonthlyMarketingGroup>();
  let attributed=0;
  for(const row of rows){
    const source=typeof row.source==='string'&&(sources as readonly string[]).includes(row.source)?row.source:'unattributed';
    const medium=typeof row.medium==='string'&&(media as readonly string[]).includes(row.medium)?row.medium:'unknown';
    const valid=source!=='unattributed'&&medium!=='unknown'&&((source==='direct')===(medium==='none'));
    const s=valid?source:'unattributed',m=valid?medium:'unknown';
    const c=valid&&s!=='direct'&&typeof row.campaign==='string'&&(campaigns as readonly string[]).includes(row.campaign)?row.campaign:'none';
    const key=[s,m,c].join('|');
    const group=groups.get(key)??{source:s,medium:m,campaign:c,...empty()};
    const count=safe(row.count),linked=safe(row.linked);
    if(linked>count)throw Error('invalid invoice linkage');
    const status=mapPublicBookingStatus(row.status).status;
    addCounts(group,status,count,linked);addCounts(totals,status,count,linked);
    if(valid)attributed=safe(attributed+count);
    groups.set(key,group);
  }
  return {totals,attributed,unattributed:totals.bookings-attributed,groups:[...groups.values()].sort((a,b)=>b.bookings-a.bookings||a.source.localeCompare(b.source)||a.medium.localeCompare(b.medium)||a.campaign.localeCompare(b.campaign))};
}
