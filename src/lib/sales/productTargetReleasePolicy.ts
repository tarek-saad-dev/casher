/** Default UI state is unavailable until the signed server capability confirms
 * the exact tenant/branch release policy. Never use a public client flag to
 * activate product accounting.
 */
export const PRODUCT_TARGET_CAPTURE_AVAILABLE: boolean = false;
export type ProductTargetReleaseState='off'|'blocked'|'ready';
export type ProductTargetReleaseScope={tenantId:string;branchId:number};
export type ProductTargetReleaseDecision={state:ProductTargetReleaseState;configured:boolean;mode:'off'|'paused'|'disposable'|'approved'};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const yes=(raw:string|undefined)=>['1','true','yes'].includes(raw?.trim().toLowerCase()??'');
const required=['POS_SALE_IDEMPOTENCY_ENABLED','PRODUCT_TARGET_LEDGER_ENABLED','PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED',
 'PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED','PRODUCT_TARGET_DASHBOARD_READ_ENABLED','PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED',
 'PRODUCT_TARGET_CLAIM_DASHBOARD_READ_ENABLED','PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED'] as const;
const off:ProductTargetReleaseDecision={state:'off',configured:false,mode:'off'};
/** Deliberate allowlist only. Environment must be provided through reviewed
 * deployment config; the user/body cannot set a scope or release decision. */
export function productTargetReleaseConfig(scope:ProductTargetReleaseScope,env:Record<string,string|undefined>=process.env):ProductTargetReleaseDecision{
 const mode=env.PRODUCT_TARGET_RELEASE_MODE;
 if(mode!=='approved'&&mode!=='disposable'&&mode!=='paused')return off;
 if(!uuid.test(scope.tenantId)||!Number.isSafeInteger(scope.branchId)||scope.branchId<=0)return off;
 let configured:unknown;
 try{configured=JSON.parse(env.PRODUCT_TARGET_RELEASE_SCOPES_JSON??'[]');}catch{return off;}
 if(!Array.isArray(configured)||configured.length<1||configured.length>20)return off;
 const keys=new Set<string>();
 for(const item of configured){
   if(!item||typeof item!=='object'||typeof item.tenantId!=='string'||!uuid.test(item.tenantId)
     ||typeof item.branchId!=='number'||!Number.isSafeInteger(item.branchId)||item.branchId<1||item.branchId>2147483647)return off;
   const key=item.tenantId.toLowerCase()+':'+item.branchId;if(keys.has(key))return off;keys.add(key);
 }
 if(!keys.has(scope.tenantId.toLowerCase()+':'+scope.branchId))return off;
 if(mode==='paused')return {state:'blocked',configured:true,mode};
 if(mode==='disposable'&&(env.CI!=='true'||env.CUT_CLUB_CLAIM_EPHEMERAL_SQL!=='1'||env.CUT_CLUB_CLAIM_EPHEMERAL_HOST!=='127.0.0.1'
   ||scope.tenantId.toLowerCase()!=='413d433e-f36b-1410-8820-009ec495c7e1'||scope.branchId!==1))return {state:'blocked',configured:true,mode};
 const ready=required.every(flag=>env[flag]==='true')&&yes(env.EMP_LEDGER_DUAL_WRITE_ENABLED)&&env.CASHER_PRODUCT_TARGET_LEDGER_READ==='1';
 return {state:ready?'ready':'blocked',configured:true,mode};
}

/** Product flags are process-wide kill switches only. An approved/paused exact
 * tenant+branch allowlist remains the entitlement to these features. Pausing
 * capture must not turn off existing readers, allocation or compensation.
 * Disposable mode is never a production scope bypass. */
export function productTargetFeatureScope(scope:ProductTargetReleaseScope,env:Record<string,string|undefined>=process.env):boolean{
 const result=productTargetReleaseConfig(scope,env);
 return result.configured&&(result.mode==='approved'||result.mode==='paused'||result.mode==='disposable'&&result.state==='ready');
}

/** A deliberately retained exact allowlist may keep historical read projections
 * available while capture/operations are off; never use this for writes. */
export function productTargetReaderScope(scope:ProductTargetReleaseScope,env:Record<string,string|undefined>=process.env):boolean{
 if(productTargetFeatureScope(scope,env))return true;
 if(env.PRODUCT_TARGET_RELEASE_MODE!==undefined&&env.PRODUCT_TARGET_RELEASE_MODE!=='off')return false;
 return productTargetReleaseConfig(scope,{...env,PRODUCT_TARGET_RELEASE_MODE:'paused'}).configured;
}
