import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','058-booking-offer-events','schema.sql');
export const bookingOfferEventsMigration:DrvoMigrationDefinition={
 migrationId:58,migrationKey:'booking-offer-events',name:'Booking offer events: weekdays, time of day and all services',
 dependencies:['booking-offers'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch BOOKING_OFFER_EVENTS_ENABLED off; the three new columns stay unread and existing offers price as before. Keep every row.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN COL_LENGTH(N'dbo.BookingOffer',N'DaysMask') IS NOT NULL
    AND COL_LENGTH(N'dbo.BookingOffer',N'StartMinute') IS NOT NULL
    AND COL_LENGTH(N'dbo.BookingOffer',N'EndMinute') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'TargetProID' AND is_nullable=1)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Window' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Days' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Target' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'IX_BookingOffer_Live')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Booking offer events schema unavailable']};
 }
};
