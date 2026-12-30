import type {Transaction} from 'mssql';
export type ScopedQueueMutation={ticketId:number;branchId:number;tenantId:string|null|undefined;userId:number;action:string;transferEmpId?:number;notes?:string|null};
export async function mutateScopedQueueInTx(_tx:Transaction,_input:ScopedQueueMutation,_env:NodeJS.ProcessEnv=process.env):Promise<{handled:true;newStatus:string}|{handled:false}>{throw Error('NOT_IMPLEMENTED')}
