// Test-driven placeholder. Not called by runtime; no configuration or route exposed.
import type {Transaction} from 'mssql';
export type VerifiedScopedHolder=Readonly<{tenantId:string;holderDigest:string}>;
export type ScopedHoldInterval=Readonly<{branchId:number;empId:number;businessDate:string;startAt:Date;endAt:Date}>;
export type ScopedHoldRequest=ScopedHoldInterval&Readonly<{holdToken:string}>;
export type ScopedHoldConsume=ScopedHoldRequest&Readonly<{bookingId:number;expectedClientId:number}>;
export async function createStrictScopedClaimHoldInTx(_tx:Transaction,_holder:VerifiedScopedHolder,_interval:ScopedHoldInterval):Promise<{holdToken:string;expiresAt:Date}>{throw Error('NOT_IMPLEMENTED');}
export async function releaseStrictScopedClaimHoldInTx(_tx:Transaction,_holder:VerifiedScopedHolder,_request:ScopedHoldRequest):Promise<'released'|'replay'>{throw Error('NOT_IMPLEMENTED');}
export async function consumeStrictScopedClaimHoldInTx(_tx:Transaction,_holder:VerifiedScopedHolder,_request:ScopedHoldConsume):Promise<'consumed'|'replay'>{throw Error('NOT_IMPLEMENTED');}
