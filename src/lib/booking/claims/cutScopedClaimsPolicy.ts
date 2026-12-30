import type {Transaction} from 'mssql';
export type ScopedClaimBinding=Readonly<{tenantId:string;branchId:number;empId:number}>;
export function cutScopedClaimsRequested(_tenantId:string,_env:NodeJS.ProcessEnv=process.env):boolean{return false}
export async function resolveCutScopedClaimModeInTx(_tx:Transaction,_binding:ScopedClaimBinding,_env:NodeJS.ProcessEnv=process.env):Promise<'legacy'|'cut_enforce'>{return 'legacy'}
