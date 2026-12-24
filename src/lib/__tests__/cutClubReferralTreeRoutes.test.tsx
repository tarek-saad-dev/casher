// @vitest-environment happy-dom
import {NextRequest,NextResponse} from 'next/server';
import {cleanup,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';

const m=vi.hoisted(()=>({requireAdmin:vi.fn(),requirePageAccess:vi.fn(),readSettings:vi.fn(),save:vi.fn(),reconcile:vi.fn(),
 staff:vi.fn(),top:vi.fn(),find:vi.fn(),pos:vi.fn(),member:vi.fn(),bff:vi.fn(),sync:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:async()=>({}),sql:{}}));
vi.mock('@/lib/api-auth',()=>({requireAdmin:m.requireAdmin,requirePageAccess:m.requirePageAccess,isAuthResult:(v:unknown)=>!(v instanceof Response)}));
vi.mock('@/lib/referrals/tree/treeEngine',async()=>({
 readTenantTreeSettings:m.readSettings,saveTenantTreeSettings:m.save,reconcileReferralTree:m.reconcile,syncReferralTreeForInvoice:m.sync,
 TreeRevisionConflict:class TreeRevisionConflict extends Error{constructor(){super('TREE_SETTINGS_CHANGED');}},
}));
vi.mock('@/lib/referrals/tree/treeRead',()=>({readStaffReferralTree:m.staff,readTopReferralTrees:m.top,findTreeClient:m.find,
 readPosReferralTree:m.pos,readMemberReferralTree:m.member}));
vi.mock('@/lib/cut-club/memberOtp',()=>({secureBffKey:m.bff,ClubAuthError:class extends Error{code='X';status=401;}}));
import * as settingsRoute from '@/app/api/admin/cut-club/referrals/tree/settings/route';
import * as treeRoute from '@/app/api/admin/cut-club/referrals/tree/route';
import * as reconcileRoute from '@/app/api/admin/cut-club/referrals/tree/reconcile/route';
import * as posRoute from '@/app/api/pos/cut-club/referral-tree/route';
import * as publicRoute from '@/app/api/public/cut-club/referrals/tree/route';
import {DEFAULT_REFERRAL_TREE_SETTINGS} from '@/lib/referrals/tree/treeSettings';
import PosReferralTree,{parsePosTree} from '@/components/pos/PosReferralTree';

const T='11111111-1111-1111-1111-111111111111';
const put=(body:unknown)=>new NextRequest('http://x/api/admin/cut-club/referrals/tree/settings',{method:'PUT',body:JSON.stringify(body)});
afterEach(()=>{cleanup();vi.unstubAllEnvs();vi.unstubAllGlobals();});
beforeEach(()=>{
 Object.values(m).forEach(f=>f.mockReset());
 m.requireAdmin.mockResolvedValue({tenantId:T,userId:13});
 m.requirePageAccess.mockResolvedValue({tenantId:T,userId:20});
});

describe('referral tree switches',()=>{
 it('keeps every route closed while both switches are off',async()=>{
  expect((await settingsRoute.GET()).status).toBe(503);
  expect((await settingsRoute.PUT(put({}))).status).toBe(503);
  expect((await treeRoute.GET(new NextRequest('http://x/t'))).status).toBe(503);
  expect((await reconcileRoute.POST()).status).toBe(503);
  expect((await posRoute.GET(new NextRequest('http://x/p?clientId=4'))).status).toBe(503);
  m.bff.mockReturnValue(true);
  expect((await publicRoute.GET(new NextRequest('http://x/q'))).status).toBe(503);
  expect(m.readSettings).not.toHaveBeenCalled();
  expect(m.pos).not.toHaveBeenCalled();
  expect(m.member).not.toHaveBeenCalled();
 });
 it('opens admin settings and trees with the admin switch alone; payouts, cashier and website stay closed',async()=>{
  vi.stubEnv('CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED','true');
  m.readSettings.mockResolvedValue({settings:null,revision:null,stored:false});
  const r=await settingsRoute.GET();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ok:true,stored:false,payoutsOn:false,settings:DEFAULT_REFERRAL_TREE_SETTINGS});
  expect((await reconcileRoute.POST()).status).toBe(503);
  expect((await posRoute.GET(new NextRequest('http://x/p?clientId=4'))).status).toBe(503);
 });
});

describe('admin referral tree API',()=>{
 beforeEach(()=>vi.stubEnv('CUT_CLUB_REFERRAL_TREE_ADMIN_ENABLED','true'));
 it('denies non-admins before reading anything',async()=>{
  m.requireAdmin.mockResolvedValue(NextResponse.json({},{status:403}));
  expect((await settingsRoute.GET()).status).toBe(403);
  expect((await settingsRoute.PUT(put({expectedRevision:null,settings:DEFAULT_REFERRAL_TREE_SETTINGS}))).status).toBe(403);
  expect(m.readSettings).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
 });
 it('saves only valid settings for the session tenant, by the session user',async()=>{
  m.save.mockResolvedValue({revision:1});
  const ok=await settingsRoute.PUT(put({expectedRevision:null,settings:DEFAULT_REFERRAL_TREE_SETTINGS}));
  expect(ok.status).toBe(200);
  expect(m.save).toHaveBeenCalledWith({tenantId:T,expectedRevision:null,settings:DEFAULT_REFERRAL_TREE_SETTINGS,userId:13});
  const bad=await settingsRoute.PUT(put({expectedRevision:1,settings:{...DEFAULT_REFERRAL_TREE_SETTINGS,level2:{enabled:true,coins:-5}}}));
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({code:'TREE_SETTING_INVALID',field:'level2.coins'});
  expect((await settingsRoute.PUT(put({settings:DEFAULT_REFERRAL_TREE_SETTINGS}))).status).toBe(400);
  expect(m.save).toHaveBeenCalledTimes(1);
 });
 it('reports a stale save as a conflict',async()=>{
  const {TreeRevisionConflict}=await import('@/lib/referrals/tree/treeEngine');
  m.save.mockRejectedValue(new TreeRevisionConflict());
  expect((await settingsRoute.PUT(put({expectedRevision:2,settings:DEFAULT_REFERRAL_TREE_SETTINGS}))).status).toBe(409);
 });
 it('looks a tree up by client or phone inside the session tenant only',async()=>{
  m.find.mockResolvedValue(77);m.staff.mockResolvedValue({root:{clientId:77}});
  const r=await treeRoute.GET(new NextRequest('http://x/t?client=01001234567'));
  expect(r.status).toBe(200);
  expect(m.find).toHaveBeenCalledWith({tenantId:T,query:'01001234567'});
  expect(m.staff).toHaveBeenCalledWith({tenantId:T,clientId:77});
  m.find.mockResolvedValue(null);
  expect((await treeRoute.GET(new NextRequest('http://x/t?client=999'))).status).toBe(404);
 });
});

describe('cashier and website reads',()=>{
 beforeEach(()=>vi.stubEnv('CUT_CLUB_REFERRAL_TREE_ENABLED','true'));
 it('cashier read needs the POS page and a valid client',async()=>{
  m.requirePageAccess.mockResolvedValue(NextResponse.json({},{status:403}));
  expect((await posRoute.GET(new NextRequest('http://x/p?clientId=4'))).status).toBe(403);
  m.requirePageAccess.mockResolvedValue({tenantId:T});
  expect((await posRoute.GET(new NextRequest('http://x/p?clientId=abc'))).status).toBe(400);
  m.pos.mockResolvedValue({size:3});
  const r=await posRoute.GET(new NextRequest('http://x/p?clientId=4'));
  expect(r.status).toBe(200);
  expect(m.pos).toHaveBeenCalledWith({tenantId:T,clientId:4});
  expect(r.headers.get('cache-control')).toContain('no-store');
 });
 it('website read takes the trusted BFF key and the opaque session only',async()=>{
  m.bff.mockReturnValue(false);
  expect((await publicRoute.GET(new NextRequest('http://x/q'))).status).toBe(401);
  expect(m.member).not.toHaveBeenCalled();
  m.bff.mockReturnValue(true);m.member.mockResolvedValue({status:'ACTIVE',size:1});
  const r=await publicRoute.GET(new NextRequest('http://x/q',{headers:{'x-cut-club-session':'S'.repeat(43)}}));
  expect(r.status).toBe(200);
  expect(m.member).toHaveBeenCalledWith('S'.repeat(43));
  m.member.mockResolvedValue(null);
  expect((await publicRoute.GET(new NextRequest('http://x/q'))).status).toBe(401);
 });
});

describe('cashier tree panel',()=>{
 const tree={size:7,direct:4,level2:3,returned:1,friendsNotBackYet:3,title:'صانع شبكة',
  next:{size:10,needed:3,coins:0,gems:1,titleAr:'صانع شبكة'},earned:{coins:35,gems:1},secondVisitCoins:15};
 it('accepts only a well-formed answer for the same customer',()=>{
  expect(parsePosTree({ok:true,clientId:4,tree},4)).toEqual(tree);
  expect(parsePosTree({ok:true,clientId:5,tree},4)).toBeNull();
  expect(parsePosTree({ok:true,clientId:4,tree:{...tree,size:-1}},4)).toBeNull();
  expect(parsePosTree({ok:true,clientId:4,tree:{...tree,next:{...tree.next,needed:0}}},4)).toBeNull();
 });
 it('shows size, next milestone and friends not back yet; hides itself when switched off',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({ok:true,clientId:4,tree}),{status:200})));
  render(<PosReferralTree clientId={4}/>);
  await waitFor(()=>expect(screen.getByTestId('pos-referral-tree-size')).toHaveTextContent('7'));
  expect(screen.getByTestId('pos-referral-tree-next')).toHaveTextContent('فاضل 3 ويوصل 10: 1 جوهرة ولقب صانع شبكة');
  expect(screen.getByText(/3 من أصحابه لسه مرجعوش/)).toBeInTheDocument();
  cleanup();
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:503})));
  const {container}=render(<PosReferralTree clientId={4}/>);
  await waitFor(()=>expect(container).toBeEmptyDOMElement());
 });
});
