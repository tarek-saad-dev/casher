/**
 * Fixed installed-schema precondition for member edit. Metadata only, no repair,
 * fallback, migration, or arbitrary table/column parameters.
 */
import 'server-only';
import type { Transaction } from 'mssql';
import {readInstalledLegacyDayOffSchema} from '@/lib/availability/installedLegacyDayOffSchema';
const REQUIRED_COLUMNS: Readonly<Record<string,readonly string[]>>={
  'dbo.Bookings':['BookingID','BookingCode','BranchID','ClientID','AssignedEmpID','Status','BookingDate','StartTime','EndTime','PublicWorkDate','PublicDayOffset','AbsoluteStartUtc','AbsoluteEndUtc','Notes','Source','UpdatedAt','QueueTicketID','ConvertedInvID','ConvertedInvType','PublicCancelledAtUtc'],
  'dbo.BookingServices':['BookingServiceID','BookingID','ProID','EmpID','Qty','Price','DurationMinutes'],
  'dbo.Location':['LegacyBranchId','TenantId','Status'],
  'dbo.TblClient':['ClientID','TenantId','Mobile'],
  'dbo.TblBranch':['BranchID','BranchCode','IsActive','PublicBookingEnabled','LifecycleStatus'],
  'dbo.TblEmp':['EmpID','TenantId','EmpName','Job','isActive','EmploymentType','IsAttendanceExempt','DefaultCheckInTime','DefaultCheckOutTime'],
  'dbo.TblEmpBranchAssignment':['EmpID','BranchID','EffectiveFrom','EffectiveTo','IsActive','CanReceiveBookings'],
  'dbo.TblPro':['ProID','TenantId','ProName','ProNameAr','SPrice1','DurationMinutes','isDeleted','ProType','CatID'],
  'dbo.TblCat':['CatID','TenantId','CatName','CatType'],
  'dbo.TblEmpBranchWorkSchedule':['ScheduleID','EmpID','BranchID','DayOfWeek','IsWorking','StartTime','EndTime','IsActive','EffectiveFrom','EffectiveTo'],
  'dbo.TblEmpTemporaryBranchTransfer':['EmpID','FromBranchID','ToBranchID','WorkDate','IsActive','StartTime','EndTime'],
  'dbo.TblEmpScheduleOverrides':['OverrideID','EmpID','OverrideDate','Type','StartTime','EndTime','Reason','IsActive','CreatedAt','CreatedBy'],
  'dbo.TblEmpAttendance':['EmpID','WorkDate','Status','CheckInTime','CheckOutTime','ScheduledStartTime','ScheduledEndTime'],
  'dbo.TblEmpDailyAdjustment':['AdjustmentID','BranchID','EmpID','BusinessDate','AdjustmentType','ReasonCode','ReasonText','Source','CreatedBy','CreatedAt','Version','IsActive','CancelledAt'],
  'dbo.TblEmpDailyAdjustmentWindow':['AdjustmentWindowID','AdjustmentID','StartTime','EndTime','EndDayOffset','SortOrder'],
  'dbo.QueueBookingSettings':['BranchID','SalonName','Timezone','Currency','BookingEnabled','AllowSpecificBarber','AllowNearestBarber','DefaultMode','SlotIntervalMinutes','MaxBookingDaysAhead','MinNoticeMinutes','DefaultServiceDurationMinutes','DefaultServiceMinutes'],
  'dbo.QueueTickets':['QueueTicketID','TicketCode','TicketNumber','Status','EmpID','ServiceStartedAt','EstimatedStartTime','QueueDate','CreatedTime','DurationMinutes'],
  'dbo.TblBookingHold':['HoldID','BranchID','EmpID','StartAt','EndAt','Status','ExpiresAt','HoldKey'],
  'dbo.TblBookingAddonTransferRequest':['BookingID','RequestID','StartAtUtc','EndAtUtc','AssignedEmpID','Status'],
  'dbo.TblBookingCashierHandoff':['BookingID'],
  'dbo.TblClientInventory':['UsedBookingID'],
  'dbo.BookingOfferRedemption':['BookingID'],
  'dbo.TblinvServHead':['ClientID','BranchID','invType','invDate'],
  'dbo.TblBookingSlotClaim':['ClaimID','EmpID','BranchID','AbsoluteSlotStartUtc','ClaimType','HoldToken','BookingID','OwnerKey','ExpiresAtUtc','CreatedAtUtc'],
  'dbo.TblPublicBookingRescheduleRequest':['RescheduleRequestID','IdempotencyKey','RequestFingerprint','BookingCode','Status','ResponseJson','LastErrorCode','NotificationSent','CreatedAt','CompletedAt'],
  'dbo.PlatformOutbox':['Id','TenantId','AggregateType','AggregateId','EventType','Payload','IdempotencyKey','CorrelationId','OccurredAt','Status','Attempts'],
  'dbo.TenantAppEntitlement':['TenantId','AppCode','Status','Source','InstalledAt','DisabledAt'],
};
const CRITICAL_TYPES: readonly (readonly [string,string,string,number|null])[]=[
  ['dbo.QueueTickets','DurationMinutes','int',4],
  ['dbo.TblBookingSlotClaim','ClaimID','bigint',8],
  ['dbo.TblBookingSlotClaim','EmpID','int',4],['dbo.TblBookingSlotClaim','BranchID','int',4],
  ['dbo.TblBookingSlotClaim','BookingID','int',4],['dbo.TblBookingSlotClaim','AbsoluteSlotStartUtc','datetime2',null],
  ['dbo.TblBookingSlotClaim','ExpiresAtUtc','datetime2',null],['dbo.TblBookingSlotClaim','CreatedAtUtc','datetime2',null],
  ['dbo.TblBookingSlotClaim','ClaimType','nvarchar',32],
  ['dbo.TblPublicBookingRescheduleRequest','RescheduleRequestID','bigint',8],
  ['dbo.TblPublicBookingRescheduleRequest','IdempotencyKey','nvarchar',256],
  ['dbo.TblPublicBookingRescheduleRequest','RequestFingerprint','char',64],
  ['dbo.TblPublicBookingRescheduleRequest','BookingCode','nvarchar',64],
  ['dbo.TblPublicBookingRescheduleRequest','Status','nvarchar',48],
  ['dbo.TblPublicBookingRescheduleRequest','ResponseJson','nvarchar',-1],
  ['dbo.TblPublicBookingRescheduleRequest','CompletedAt','datetime2',null],
  ['dbo.PlatformOutbox','Id','bigint',8],['dbo.PlatformOutbox','TenantId','uniqueidentifier',16],
  ['dbo.PlatformOutbox','Payload','nvarchar',-1],['dbo.PlatformOutbox','IdempotencyKey','nvarchar',512],
  ['dbo.PlatformOutbox','OccurredAt','datetime2',null],
];
export async function assertMemberMoveInstalledSchema(tx:Pick<Transaction,'request'>){
  const cols=Object.entries(REQUIRED_COLUMNS).flatMap(([table,fields])=>fields.map(field=>"(N'"+table+"',N'"+field+"')")).join(',');
  const types=CRITICAL_TYPES.map(([table,field,type,width])=>"(N'"+table+"',N'"+field+"',N'"+type+"',"+(width??'NULL')+")").join(',');
  const proof=await tx.request().query<{Ready:number}>(`
    SELECT CASE WHEN NOT EXISTS(
      SELECT 1 FROM (VALUES ${cols}) req(TableName,ColumnName)
      WHERE COL_LENGTH(req.TableName,req.ColumnName) IS NULL
    ) AND NOT EXISTS(
      SELECT 1 FROM (VALUES ${types}) req(TableName,ColumnName,TypeName,MaxLength)
      WHERE NOT EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON c.user_type_id=t.user_type_id
       WHERE c.object_id=OBJECT_ID(req.TableName,N'U') AND c.name=req.ColumnName AND t.name=req.TypeName
       AND(req.MaxLength IS NULL OR c.max_length=req.MaxLength))
    ) AND EXISTS(
      SELECT 1 FROM sys.indexes i WHERE i.object_id=OBJECT_ID(N'dbo.TblBookingSlotClaim',N'U')
       AND i.is_unique=1 AND i.is_disabled=0 AND i.is_hypothetical=0 AND i.has_filter=0
       AND 2=(SELECT COUNT(*) FROM sys.index_columns k WHERE k.object_id=i.object_id AND k.index_id=i.index_id AND k.key_ordinal>0)
       AND 2=(SELECT COUNT(*) FROM sys.index_columns k JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
          WHERE k.object_id=i.object_id AND k.index_id=i.index_id AND k.key_ordinal>0 AND c.name IN(N'EmpID',N'AbsoluteSlotStartUtc'))
    ) AND EXISTS(
      SELECT 1 FROM sys.indexes i JOIN sys.index_columns k ON i.object_id=k.object_id AND i.index_id=k.index_id
       JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
       WHERE i.object_id=OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U')
        AND i.is_unique=1 AND i.is_disabled=0 AND i.is_hypothetical=0 AND i.has_filter=0
        AND k.key_ordinal=1 AND c.name=N'IdempotencyKey'
        AND NOT EXISTS(SELECT 1 FROM sys.index_columns extra WHERE extra.object_id=i.object_id AND extra.index_id=i.index_id AND extra.key_ordinal>1)
    ) THEN 1 ELSE 0 END AS Ready
  `);
  if(proof.recordset.length!==1||proof.recordset[0].Ready!==1)throw Error('SCHEDULE_SCHEMA_UNPROVEN');
  await readInstalledLegacyDayOffSchema(tx);
}

// Fixed guard-category facts for signed read-only diagnosis. Never return table,
// column, index names, SQL errors, values or arbitrary metadata to the caller.
const COLUMN_FACTS={
  "dbo.Bookings": "bookingHeaderColumnsReady",
  "dbo.BookingServices": "bookingLineColumnsReady",
  "dbo.Location": "locationColumnsReady",
  "dbo.TblClient": "clientColumnsReady",
  "dbo.TblBranch": "branchColumnsReady",
  "dbo.TblEmp": "employeeColumnsReady",
  "dbo.TblEmpBranchAssignment": "branchAssignmentColumnsReady",
  "dbo.TblPro": "serviceColumnsReady",
  "dbo.TblCat": "categoryColumnsReady",
  "dbo.TblEmpBranchWorkSchedule": "weeklyScheduleColumnsReady",
  "dbo.TblEmpTemporaryBranchTransfer": "temporaryTransferColumnsReady",
  "dbo.TblEmpScheduleOverrides": "scheduleOverrideColumnsReady",
  "dbo.TblEmpAttendance": "attendanceColumnsReady",
  "dbo.TblEmpDailyAdjustment": "dailyAdjustmentColumnsReady",
  "dbo.TblEmpDailyAdjustmentWindow": "dailyWindowColumnsReady",
  "dbo.QueueBookingSettings": "queueSettingsColumnsReady",
  "dbo.QueueTickets": "queueTicketsColumnsReady",
  "dbo.TblBookingHold": "holdColumnsReady",
  "dbo.TblBookingAddonTransferRequest": "addonTransferColumnsReady",
  "dbo.TblBookingCashierHandoff": "handoffColumnsReady",
  "dbo.TblClientInventory": "clientInventoryColumnsReady",
  "dbo.BookingOfferRedemption": "offerRedemptionColumnsReady",
  "dbo.TblinvServHead": "invoiceHeaderColumnsReady",
  "dbo.TblBookingSlotClaim": "slotClaimColumnsReady",
  "dbo.TblPublicBookingRescheduleRequest": "rescheduleReceiptColumnsReady",
  "dbo.PlatformOutbox": "outboxColumnsReady",
  "dbo.TenantAppEntitlement": "entitlementColumnsReady"
} as const;
const TYPE_FACTS={
  "dbo.QueueTickets": "queueDurationTypeReady",
  "dbo.TblBookingSlotClaim": "slotClaimTypesReady",
  "dbo.TblPublicBookingRescheduleRequest": "rescheduleReceiptTypesReady",
  "dbo.PlatformOutbox": "outboxTypesReady"
} as const;
export const MEMBER_MOVE_FACT_KEYS=[...Object.values(COLUMN_FACTS),...Object.values(TYPE_FACTS),'slotClaimUniqueIndexReady','rescheduleReceiptUniqueIndexReady','legacyDayOffVariantReady'] as const;
export type MemberMoveSchemaFacts=Record<(typeof MEMBER_MOVE_FACT_KEYS)[number],boolean>;
export function emptyMemberMoveSchemaFacts():MemberMoveSchemaFacts{
  return Object.fromEntries(MEMBER_MOVE_FACT_KEYS.map(k=>[k,false])) as MemberMoveSchemaFacts;
}
export async function readMemberMoveSchemaFacts(db:Pick<Transaction,'request'>):Promise<MemberMoveSchemaFacts>{
  // Any future change to the fixed required-table/type lists must add matching
  // fact categories or this diagnostic refuses rather than silently omitting a guard.
  if(Object.keys(REQUIRED_COLUMNS).length!==Object.keys(COLUMN_FACTS).length ||
      Object.keys(REQUIRED_COLUMNS).some(table=>!(table in COLUMN_FACTS)) ||
      new Set(CRITICAL_TYPES.map(x=>x[0])).size!==Object.keys(TYPE_FACTS).length ||
      CRITICAL_TYPES.some(x=>!(x[0] in TYPE_FACTS)))throw Error('SCHEDULE_SCHEMA_FACTS_UNPROVEN');
  const select:string[]=[];
  for(const [table,alias] of Object.entries(COLUMN_FACTS)){
    const cols=REQUIRED_COLUMNS[table].map(field=>"(N'"+table+"',N'"+field+"')").join(',');
    select.push(`CASE WHEN NOT EXISTS(SELECT 1 FROM (VALUES ${cols}) req(TableName,ColumnName)
      WHERE COL_LENGTH(req.TableName,req.ColumnName) IS NULL) THEN 1 ELSE 0 END AS ${alias}`);
  }
  for(const [table,alias] of Object.entries(TYPE_FACTS)){
    const types=CRITICAL_TYPES.filter(x=>x[0]===table).map(([t,f,type,w])=>"(N'"+t+"',N'"+f+"',N'"+type+"',"+(w??'NULL')+")").join(',');
    select.push(`CASE WHEN NOT EXISTS(SELECT 1 FROM (VALUES ${types}) req(TableName,ColumnName,TypeName,MaxLength)
      WHERE NOT EXISTS(SELECT 1 FROM sys.columns c JOIN sys.types t ON c.user_type_id=t.user_type_id
       WHERE c.object_id=OBJECT_ID(req.TableName,N'U') AND c.name=req.ColumnName AND t.name=req.TypeName
       AND(req.MaxLength IS NULL OR c.max_length=req.MaxLength))) THEN 1 ELSE 0 END AS ${alias}`);
  }
  select.push(`CASE WHEN EXISTS(
      SELECT 1 FROM sys.indexes i WHERE i.object_id=OBJECT_ID(N'dbo.TblBookingSlotClaim',N'U')
       AND i.is_unique=1 AND i.is_disabled=0 AND i.is_hypothetical=0 AND i.has_filter=0
       AND 2=(SELECT COUNT(*) FROM sys.index_columns k WHERE k.object_id=i.object_id AND k.index_id=i.index_id AND k.key_ordinal>0)
       AND 2=(SELECT COUNT(*) FROM sys.index_columns k JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
          WHERE k.object_id=i.object_id AND k.index_id=i.index_id AND k.key_ordinal>0 AND c.name IN(N'EmpID',N'AbsoluteSlotStartUtc'))
    ) THEN 1 ELSE 0 END AS slotClaimUniqueIndexReady`);
  select.push(`CASE WHEN EXISTS(
      SELECT 1 FROM sys.indexes i JOIN sys.index_columns k ON i.object_id=k.object_id AND i.index_id=k.index_id
       JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
       WHERE i.object_id=OBJECT_ID(N'dbo.TblPublicBookingRescheduleRequest',N'U')
        AND i.is_unique=1 AND i.is_disabled=0 AND i.is_hypothetical=0 AND i.has_filter=0
        AND k.key_ordinal=1 AND c.name=N'IdempotencyKey'
        AND NOT EXISTS(SELECT 1 FROM sys.index_columns extra WHERE extra.object_id=i.object_id AND extra.index_id=i.index_id AND extra.key_ordinal>1)
    ) THEN 1 ELSE 0 END AS rescheduleReceiptUniqueIndexReady`);
  const result=await db.request().query<Record<string,number>>(`SELECT ${select.join(',')}`);
  const expected=MEMBER_MOVE_FACT_KEYS.filter(k=>k!=='legacyDayOffVariantReady');
  const row=result.recordset[0];
  if(result.recordset.length!==1||!row||Object.keys(row).length!==expected.length||
      expected.some(k=>row[k]!==0&&row[k]!==1))throw Error('SCHEDULE_SCHEMA_FACTS_UNPROVEN');
  const facts=emptyMemberMoveSchemaFacts();
  for(const k of expected)facts[k]=row[k]===1;
  try{await readInstalledLegacyDayOffSchema(db);facts.legacyDayOffVariantReady=true;}catch{/* unavailable or unproved variant */}
  return facts;
}
