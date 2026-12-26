import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','054-booking-offers','schema.sql');
export const bookingOffersMigration:DrvoMigrationDefinition={
 migrationId:54,migrationKey:'booking-offers',name:'Booking offers and gifts with their redemptions',
 dependencies:['booking-prerequisites'],checksum:checksumFile(SCHEMA),
 control:{kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short',
  rollbackStrategy:'Switch BOOKING_OFFERS_ENABLED off; the two new tables stay unread. Keep every offer and redemption row.'},
 async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
 async verify(ctx){
  const r=await ctx.pool.request().query(`
   SELECT CASE WHEN OBJECT_ID(N'dbo.BookingOffer',N'U') IS NOT NULL
    AND OBJECT_ID(N'dbo.BookingOfferRedemption',N'U') IS NOT NULL
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Shape' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'CK_BookingOffer_Status' AND is_disabled=0)
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOffer') AND name=N'IX_BookingOffer_Live')
    AND EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'dbo.BookingOfferRedemption') AND name=N'UX_BookingOfferRedemption_Booking')
    AND EXISTS(SELECT 1 FROM sys.foreign_keys WHERE parent_object_id=OBJECT_ID(N'dbo.BookingOfferRedemption') AND name=N'FK_BookingOfferRedemption_Offer')
    THEN 1 ELSE 0 END AS Ready;`);
  const ok=Number(r.recordset[0]?.Ready)===1;
  return {ok,failures:ok?[]:['Booking offers schema unavailable']};
 }
};
