import path from 'path';
import {checksumFile} from '../checksum';
import {executeSqlFile} from '../sqlBatch';
import type {DrvoMigrationDefinition} from '../types';
const SCHEMA=path.join(__dirname,'..','..','..','db','drvo-migrations','069-queue-ticket-duration','schema.sql');
export const queueTicketDurationMigration:DrvoMigrationDefinition={
  migrationId:69,migrationKey:'queue-ticket-duration',name:'Optional authoritative queue ticket head duration',
  dependencies:['booking-prerequisites'],checksum:checksumFile(SCHEMA),
  control:{kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short',
    rollbackStrategy:'Retain the nullable additive column without a default or historical backfill. Keep reschedule disabled until scoped writer and live metadata gates pass; never drop the column or reconstruct historical durations.'},
  async apply(ctx){await executeSqlFile(ctx.pool,SCHEMA);},
  async verify(ctx){
    const r=await ctx.pool.request().query(`
      SELECT CASE WHEN EXISTS(
        SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id=c.user_type_id
        WHERE c.object_id=OBJECT_ID(N'dbo.QueueTickets',N'U') AND c.name=N'DurationMinutes'
          AND t.name=N'int' AND c.max_length=4 AND c.is_nullable=1 AND c.default_object_id=0 AND c.is_computed=0
          AND c.user_type_id=c.system_type_id
      ) THEN 1 ELSE 0 END AS Ready;
    `);
    const ok=r.recordset.length===1&&Number(r.recordset[0]?.Ready)===1;
    return {ok,failures:ok?[]:['QueueTickets.DurationMinutes does not match reviewed nullable INT without default']};
  },
};
