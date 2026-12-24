import 'server-only';
import {getPool,sql} from '@/lib/db';
import {getCutClubSession} from '@/lib/cut-club/memberOtp';
import {DEFAULT_REFERRAL_TREE_SETTINGS,type ReferralTreeSettings} from './treeSettings';
import {buildTree,currentTitle,memberVisibleName,nextMilestone,phoneKey,sameDayJoinFlags,TREE_KIND_LABEL_AR,type TreeEdge} from './treeModel';
import {readTenantTreeSettings} from './treeEngine';

type Db={request():InstanceType<typeof sql.Request>};
const MAX_NODES=300;
const iso=(d:unknown)=>{const t=d instanceof Date?d:new Date(String(d));return Number.isFinite(t.getTime())?t.toISOString():null;};

async function edgesFor(db:Db,tenant:string,root:number,depth:1|2){
 const r=await db.request().input('tenant',sql.UniqueIdentifier,tenant).input('root',sql.Int,root)
  .input('depth',sql.Int,depth).input('max',sql.Int,MAX_NODES).query(`
  WITH l1 AS(SELECT c.ClaimID,c.ReferrerClientID,c.ReferredClientID,c.AppliedAtUtc,c.FirstPaidInvID
    FROM dbo.TblReferralVisitClaim c WHERE c.TenantId=@tenant AND c.ReferrerClientID=@root AND c.Status=N'APPLIED'),
   l2 AS(SELECT c.ClaimID,c.ReferrerClientID,c.ReferredClientID,c.AppliedAtUtc,c.FirstPaidInvID
    FROM dbo.TblReferralVisitClaim c JOIN l1 ON l1.ReferredClientID=c.ReferrerClientID
    WHERE @depth>=2 AND c.TenantId=@tenant AND c.Status=N'APPLIED' AND c.ReferredClientID<>@root),
   e AS(SELECT * FROM l1 UNION ALL SELECT * FROM l2)
  SELECT TOP(@max) e.ClaimID,e.ReferrerClientID,e.ReferredClientID,e.AppliedAtUtc,
   CONVERT(CHAR(10),h.invDate,23) AS JoinDay,cl.Name,cl.Mobile,
   CASE WHEN EXISTS(SELECT 1 FROM dbo.TblinvServHead x WHERE x.ClientID=e.ReferredClientID AND x.invType=N'مبيعات'
     AND x.invID<>e.FirstPaidInvID AND x.GrandTotal>0 AND x.Payment>=x.GrandTotal AND ISNULL(x.PayDue,0)<=0
     AND ISNULL(x.isActive,N'no')=N'no') THEN 1 ELSE 0 END AS Returned
  FROM e JOIN dbo.TblClient cl ON cl.ClientID=e.ReferredClientID AND cl.TenantId=@tenant
  LEFT JOIN dbo.TblinvServHead h ON h.invID=e.FirstPaidInvID AND h.invType=N'مبيعات'
  ORDER BY e.AppliedAtUtc,e.ClaimID;`);
 return r.recordset as Array<{ClaimID:number;ReferrerClientID:number;ReferredClientID:number;AppliedAtUtc:Date|null;JoinDay:string|null;Name:string|null;Mobile:string|null;Returned:number}>;
}

async function awardsFor(db:Db,tenant:string,client:number,take:number){
 const r=await db.request().input('tenant',sql.UniqueIdentifier,tenant).input('c',sql.Int,client).input('take',sql.Int,take).query(`
  SELECT TOP(@take) a.AwardID,a.Kind,a.Coins,a.Gems,a.TitleAr,a.Status,a.HoldReason,a.MilestoneSize,a.CreatedAtUtc,a.SourceClientID,a.SourceInvID,
   a.ReversalReason,s.Name AS SourceName
  FROM dbo.CutClubReferralTreeAward a LEFT JOIN dbo.TblClient s ON s.ClientID=a.SourceClientID AND s.TenantId=a.TenantId
  WHERE a.TenantId=@tenant AND a.BeneficiaryClientID=@c ORDER BY a.CreatedAtUtc DESC,a.AwardID DESC;
  SELECT ISNULL(SUM(CASE WHEN Status=N'ACTIVE' THEN Coins ELSE 0 END),0) AS Coins,
   ISNULL(SUM(CASE WHEN Status=N'ACTIVE' THEN Gems ELSE 0 END),0) AS Gems,
   ISNULL(SUM(CASE WHEN Status=N'WITHHELD' THEN 1 ELSE 0 END),0) AS Withheld
  FROM dbo.CutClubReferralTreeAward WHERE TenantId=@tenant AND BeneficiaryClientID=@c;`);
 const sets=r.recordsets as unknown as [Array<Record<string,unknown>>,Array<{Coins:number;Gems:number;Withheld:number}>];
 return {rows:sets[0]??[],totals:sets[1]?.[0]??{Coins:0,Gems:0,Withheld:0}};
}

async function settingsForDisplay(db:Db,tenant:string){
 const s=await readTenantTreeSettings(db,tenant);
 return {settings:s.settings??DEFAULT_REFERRAL_TREE_SETTINGS,stored:s.stored&&!!s.settings,revision:s.revision};
}

function milestoneView(settings:ReferralTreeSettings,size:number,activeSizes:number[]){
 const steps=settings.milestones.enabled?settings.milestones.steps:[];
 const titles=new Map(steps.map(s=>[s.size,s.titleAr]));
 return {
  depth:settings.milestones.depth,
  steps:steps.map(s=>({size:s.size,coins:s.coins,gems:s.gems,titleAr:s.titleAr,reached:activeSizes.includes(s.size)})),
  next:(()=>{const n=nextMilestone(size,steps);return n?{size:n.size,needed:n.needed,coins:n.coins,gems:n.gems,titleAr:n.titleAr}:null;})(),
  title:currentTitle(activeSizes,titles),
 };
}

async function core(db:Db,tenant:string,root:number){
 const {settings,stored,revision}=await settingsForDisplay(db,tenant);
 const raw=await edgesFor(db,tenant,root,2);
 const edges:TreeEdge[]=raw.map(e=>({parentId:Number(e.ReferrerClientID),childId:Number(e.ReferredClientID),claimId:Number(e.ClaimID),
  joinedAt:e.JoinDay??(iso(e.AppliedAtUtc)?.slice(0,10)??null),returned:Number(e.Returned)===1,name:e.Name}));
 const nodes=buildTree(root,edges,2,MAX_NODES);
 const direct=nodes.filter(n=>n.depth===1).length,level2=nodes.filter(n=>n.depth===2).length;
 const size=settings.milestones.depth===1?direct:direct+level2;
 const aw=await awardsFor(db,tenant,root,50);
 const activeSizes=aw.rows.filter(a=>a.Kind==='MILESTONE'&&a.Status==='ACTIVE').map(a=>Number(a.MilestoneSize));
 return {settings,stored,revision,raw,nodes,direct,level2,size,aw,milestones:milestoneView(settings,size,activeSizes)};
}

/** Staff view (admin CUT CLUB). Names and client ids of the tree, rewards and review flags. */
export async function readStaffReferralTree(input:{tenantId:string;clientId:number;db?:Db}){
 const db=input.db??await getPool();
 const head=await db.request().input('tenant',sql.UniqueIdentifier,input.tenantId).input('c',sql.Int,input.clientId).query(`
  SELECT c.ClientID,c.Name,c.Mobile,p.ReferrerClientID,rp.Name AS ReferrerName
  FROM dbo.TblClient c
  LEFT JOIN dbo.TblReferralVisitClaim p ON p.TenantId=c.TenantId AND p.ReferredClientID=c.ClientID AND p.Status=N'APPLIED'
  LEFT JOIN dbo.TblClient rp ON rp.ClientID=p.ReferrerClientID AND rp.TenantId=c.TenantId
  WHERE c.TenantId=@tenant AND c.ClientID=@c;`);
 const h=head.recordset[0];
 if(!h)return null;
 const t=await core(db,input.tenantId,input.clientId);
 const rootPhone=phoneKey(h.Mobile);
 const phoneOf=new Map(t.raw.map(e=>[Number(e.ReferredClientID),phoneKey(e.Mobile)]));
 return {
  root:{clientId:input.clientId,name:h.Name??null},
  referrer:h.ReferrerClientID==null?null:{clientId:Number(h.ReferrerClientID),name:h.ReferrerName??null},
  size:t.size,direct:t.direct,level2:t.level2,returned:t.nodes.filter(n=>n.returned).length,
  nodes:t.nodes.map(n=>({clientId:n.clientId,parentId:n.parentId,depth:n.depth,name:n.name,joinedAt:n.joinedAt,returned:n.returned,
   samePhoneAsRoot:rootPhone!==null&&phoneOf.get(n.clientId)===rootPhone})),
  milestones:t.milestones,
  earned:{coins:Number(t.aw.totals.Coins),gems:Number(t.aw.totals.Gems),withheld:Number(t.aw.totals.Withheld)},
  awards:t.aw.rows.map(a=>({id:String(a.AwardID),kind:String(a.Kind),label:TREE_KIND_LABEL_AR[String(a.Kind)]??String(a.Kind),
   coins:Number(a.Coins),gems:Number(a.Gems),titleAr:(a.TitleAr as string|null)??null,status:String(a.Status),
   holdReason:(a.HoldReason as string|null)??null,reversalReason:(a.ReversalReason as string|null)??null,
   milestoneSize:a.MilestoneSize==null?null:Number(a.MilestoneSize),sourceName:(a.SourceName as string|null)??null,
   sourceInvoiceId:a.SourceInvID==null?null:Number(a.SourceInvID),createdAt:iso(a.CreatedAtUtc)})),
  flags:{sameDayJoins:sameDayJoinFlags(t.nodes.filter(n=>n.depth===1).map(n=>n.joinedAt),t.settings.limits.sameDayJoinFlag),
   samePhone:t.nodes.filter(n=>rootPhone!==null&&phoneOf.get(n.clientId)===rootPhone).length},
  settingsStored:t.stored,
 };
}

/** Cashier view: counts only, for the customer at the counter. */
export async function readPosReferralTree(input:{tenantId:string;clientId:number;db?:Db}){
 const db=input.db??await getPool();
 const ok=await db.request().input('tenant',sql.UniqueIdentifier,input.tenantId).input('c',sql.Int,input.clientId)
  .query('SELECT 1 AS Ok FROM dbo.TblClient WHERE TenantId=@tenant AND ClientID=@c;');
 if(!ok.recordset.length)return null;
 const t=await core(db,input.tenantId,input.clientId);
 const waiting=t.nodes.filter(n=>n.depth===1&&!n.returned).length;
 return {size:t.size,direct:t.direct,level2:t.level2,returned:t.nodes.filter(n=>n.depth===1&&n.returned).length,
  friendsNotBackYet:waiting,title:t.milestones.title,next:t.milestones.next,
  earned:{coins:Number(t.aw.totals.Coins),gems:Number(t.aw.totals.Gems)},
  secondVisitCoins:t.settings.secondVisit.enabled?t.settings.secondVisit.referrerCoins:0};
}

/** The signed-in member's own tree, for the website. Other customers appear by first name only,
 * with no ids, phones or invoices; node ids are positions in this answer. */
export async function readMemberReferralTree(token:unknown){
 const member=await getCutClubSession(token);
 if(!member)return null;
 if(member.linkStatus!=='ACTIVE'||!member.legacyClientId)return {status:'LINK_REQUIRED' as const};
 const db=await getPool();
 const me=await db.request().input('tenant',sql.UniqueIdentifier,member.tenantId).input('c',sql.Int,member.legacyClientId)
  .query('SELECT Name FROM dbo.TblClient WHERE TenantId=@tenant AND ClientID=@c;');
 if(me.recordset.length!==1)throw Error('TREE_MEMBER_INCONSISTENT');
 const t=await core(db,member.tenantId,member.legacyClientId);
 const ids=new Map<number,string>();
 t.nodes.forEach((n,i)=>ids.set(n.clientId,'n'+(i+1)));
 const s=t.settings;
 return {
  status:'ACTIVE' as const,
  me:{name:memberVisibleName(me.recordset[0].Name)},
  size:t.size,direct:t.direct,level2:t.level2,
  nodes:t.nodes.map(n=>({id:ids.get(n.clientId)!,parent:n.depth===1?'me':ids.get(n.parentId)??'me',depth:n.depth,
   name:memberVisibleName(n.name),joinedMonth:n.joinedAt?n.joinedAt.slice(0,7):null,returned:n.returned})),
  milestones:t.milestones,
  earned:{coins:Number(t.aw.totals.Coins),gems:Number(t.aw.totals.Gems)},
  rules:{secondVisitFriendCoins:s.secondVisit.enabled?s.secondVisit.friendCoins:0,secondVisitReferrerCoins:s.secondVisit.enabled?s.secondVisit.referrerCoins:0,
   level2Coins:s.level2.enabled?s.level2.coins:0},
  history:t.aw.rows.filter(a=>a.Status==='ACTIVE').slice(0,20).map((a,i)=>({id:'h'+(i+1),title:TREE_KIND_LABEL_AR[String(a.Kind)]??'مكافأة شجرة',
   coins:Number(a.Coins),gems:Number(a.Gems),titleAr:(a.TitleAr as string|null)??null,at:iso(a.CreatedAtUtc)})),
 };
}

/** Biggest trees, for the admin leaderboard. */
export async function readTopReferralTrees(input:{tenantId:string;take?:number;db?:Db}){
 const db=input.db??await getPool();
 const take=Math.min(Math.max(Math.trunc(input.take??20),1),100);
 const r=await db.request().input('tenant',sql.UniqueIdentifier,input.tenantId).input('take',sql.Int,take).query(`
  WITH d AS(SELECT c1.ReferrerClientID,COUNT_BIG(DISTINCT c1.ReferredClientID) AS Direct,COUNT_BIG(DISTINCT c2.ReferredClientID) AS Level2
   FROM dbo.TblReferralVisitClaim c1
   LEFT JOIN dbo.TblReferralVisitClaim c2 ON c2.TenantId=c1.TenantId AND c2.ReferrerClientID=c1.ReferredClientID
    AND c2.Status=N'APPLIED' AND c2.ReferredClientID<>c1.ReferrerClientID
   WHERE c1.TenantId=@tenant AND c1.Status=N'APPLIED' GROUP BY c1.ReferrerClientID)
  SELECT TOP(@take) d.ReferrerClientID,d.Direct,d.Level2,cl.Name
  FROM d JOIN dbo.TblClient cl ON cl.ClientID=d.ReferrerClientID AND cl.TenantId=@tenant
  ORDER BY d.Direct+d.Level2 DESC,d.Direct DESC,d.ReferrerClientID;
  SELECT Kind,Status,COUNT_BIG(*) AS N,ISNULL(SUM(CAST(Coins AS BIGINT)),0) AS Coins,ISNULL(SUM(Gems),0) AS Gems
  FROM dbo.CutClubReferralTreeAward WHERE TenantId=@tenant GROUP BY Kind,Status;`);
 const sets=r.recordsets as unknown as [Array<{ReferrerClientID:number;Direct:number;Level2:number;Name:string|null}>,Array<{Kind:string;Status:string;N:number;Coins:number;Gems:number}>];
 return {
  top:(sets[0]??[]).map(x=>({clientId:Number(x.ReferrerClientID),name:x.Name??null,direct:Number(x.Direct),level2:Number(x.Level2),size:Number(x.Direct)+Number(x.Level2)})),
  totals:(sets[1]??[]).map(x=>({kind:x.Kind,status:x.Status,count:Number(x.N),coins:Number(x.Coins),gems:Number(x.Gems)})),
 };
}

/** Admin lookup: a client id, or a mobile number compared on its last 10 digits. */
export async function findTreeClient(input:{tenantId:string;query:string;db?:Db}){
 const db=input.db??await getPool();
 const q=input.query.trim();
 if(/^\d{1,9}$/.test(q))return Number(q);
 const key=phoneKey(q);
 if(!key)return null;
 const r=await db.request().input('tenant',sql.UniqueIdentifier,input.tenantId).input('p',sql.NVarChar(10),key).query(`
  SELECT TOP(2) ClientID FROM dbo.TblClient WHERE TenantId=@tenant
   AND (RIGHT(REPLACE(REPLACE(ISNULL(Mobile,N''),N' ',N''),N'-',N''),10)=@p OR RIGHT(REPLACE(REPLACE(ISNULL(Phone,N''),N' ',N''),N'-',N''),10)=@p);`);
 return r.recordset.length===1?Number(r.recordset[0].ClientID):null;
}
