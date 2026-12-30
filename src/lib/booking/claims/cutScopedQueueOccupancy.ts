import type {Transaction} from 'mssql';
export type ScopedQueueInput={tenantId:string|null|undefined;branchId:number;empId:number;businessDate:string;startAt:Date;endAt:Date;durationMinutes:number|null;force?:boolean;linkedBookingId?:number|null};
export async function assertScopedQueueCreateInTx(_tx:Transaction,_input:ScopedQueueInput,_env:NodeJS.ProcessEnv=process.env):Promise<'legacy'|'cut_enforce'>{throw Error('NOT_IMPLEMENTED');}
