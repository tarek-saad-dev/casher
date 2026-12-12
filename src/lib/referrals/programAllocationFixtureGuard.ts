import 'server-only';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
export async function assertDisposableReferralTransaction(tx:Transaction){
 if(process.env.CI!=='true'||process.env.REFERRAL_EPHEMERAL_SQL!=='1'||process.env.DECEMBER_EPHEMERAL_SQL!=='1'||
    process.env.CUT_CLUB_EPHEMERAL_SQL!=='1'||process.env.CUT_CLUB_EPHEMERAL_HOST!=='127.0.0.1'||
    process.env.DB_SERVER||process.env.CLOUD_DB_SERVER)throw Error('ALLOCATION_FIXTURE_ONLY');
 const guard=await new sql.Request(tx).query("SELECT DB_NAME() db,SUSER_SNAME() login,XACT_STATE() xs,@@TRANCOUNT tc;");
 const g=guard.recordset[0];
 if(g?.db!=='last132_agent'||g?.login!=='drvo_agent'||g?.xs!==1||g?.tc!==1)throw Error('ALLOCATION_UNSAFE_TRANSACTION');
}
