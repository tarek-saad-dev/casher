import {businessDateTimeToEpochMs,isBusinessDateString,isHhmm,shiftBusinessDate} from '@/lib/booking/domain/BusinessDate';

function datePart(value:unknown):string|null{
  if(value instanceof Date&&Number.isFinite(value.getTime()))return value.toISOString().slice(0,10);
  return typeof value==='string'&&isBusinessDateString(value)?value:null;
}
function clockPart(value:unknown):string|null{
  if(value instanceof Date&&Number.isFinite(value.getTime())&&value.getUTCSeconds()===0&&value.getUTCMilliseconds()===0){
    return value.toISOString().slice(11,16);
  }
  if(typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d(?::00(?:\.0+)?)?$/.test(value))return value.slice(0,5);
  return null;
}
export type StoredArrivalInterval={BookingDate:unknown;StartTime:unknown;EndTime:unknown;PublicWorkDate:unknown;PublicDayOffset:unknown;AbsoluteStartUtc:unknown;AbsoluteEndUtc:unknown};
/** Only exact canonical persisted interval is authoritative. Never round or infer missing duration. */
function readExactStoredInterval(row:StoredArrivalInterval,canonicalCalendar:boolean){
  const day=datePart(row.PublicWorkDate),legacyDay=datePart(row.BookingDate);
  const startClock=clockPart(row.StartTime),endClock=clockPart(row.EndTime),offset=row.PublicDayOffset;
  if(!day||!legacyDay||!startClock||!endClock||!isHhmm(startClock)||!isHhmm(endClock)||(offset!==0&&offset!==1)||
     !(row.AbsoluteStartUtc instanceof Date)||!(row.AbsoluteEndUtc instanceof Date))return null;
  if(legacyDay!==(canonicalCalendar?shiftBusinessDate(day,offset):day))return null;
  const startMs=row.AbsoluteStartUtc.getTime(),endMs=row.AbsoluteEndUtc.getTime(),duration=(endMs-startMs)/60000;
  if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs%60000!==0||endMs%60000!==0||!Number.isSafeInteger(duration)||duration<=0||duration>2147483647)return null;
  try{
    if(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:startClock,calendarDayOffset:offset})!==startMs)return null;
    if(!([offset,1] as const).some(dayOffset=>businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:endClock,calendarDayOffset:dayOffset})===endMs))return null;
  }catch{return null;}
  return {startMs,endMs,durationMinutes:duration};
}

/** Existing legacy arrival contract; deliberately unchanged while scoped release is OFF. */
export function readStoredArrivalInterval(row:StoredArrivalInterval){return readExactStoredInterval(row,false);}
/** Canonical bookings persist BookingDate as the start calendar day, PublicWorkDate as
 * the owning operational day, and dayOffset as their exact relationship. */
export function readScopedCanonicalBookingInterval(row:StoredArrivalInterval){return readExactStoredInterval(row,true);}
