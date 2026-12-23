/**
 * Production admission for CUT CLUB website reward purchase. Default closed.
 * Needs the explicit production switch, the expected production database name
 * (never the staging database), one allow-listed tenant:branch and the staging
 * pilot switched off. The SQL port re-checks the database name inside the
 * purchase transaction, so an environment flag alone never unlocks a debit.
 */
type Env=Readonly<Record<string,string|undefined>>;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type ProductionRewardScope=Readonly<{tenant:string;branchId:number;db:string}>;

export function productionRewardPurchaseScope(tenantId:string|null,e:Env=process.env):ProductionRewardScope|null{
  if(e.CUT_CLUB_REWARD_PURCHASE_PRODUCTION!=='1')return null;
  if(e.CUT_CLUB_STAGING_REWARD_PURCHASE_ENABLED==='true')return null;
  if(typeof tenantId!=='string'||!UUID.test(tenantId))return null;
  const db=e.CUT_CLUB_REWARD_PURCHASE_PRODUCTION_DB;
  if(!db||!/^[A-Za-z0-9_]{1,128}$/.test(db)||db.toLowerCase()==='last132_agent')return null;
  const raw=e.CUT_CLUB_REWARD_PURCHASE_PRODUCTION_BRANCH_ID??'';
  if(!/^[1-9][0-9]{0,9}$/.test(raw))return null;
  const branchId=Number(raw);
  if(!Number.isSafeInteger(branchId)||branchId>2147483647)return null;
  const tenant=tenantId.toLowerCase();
  const allowed=(e.CUT_CLUB_REWARD_PURCHASE_PRODUCTION_SCOPES??'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  if(!allowed.includes(tenant+':'+branchId))return null;
  return Object.freeze({tenant,branchId,db});
}
