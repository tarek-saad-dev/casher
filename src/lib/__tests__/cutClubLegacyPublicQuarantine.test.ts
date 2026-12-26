import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { describe,it,expect,vi,beforeEach,afterEach } from 'vitest';
import { GET as balance } from '@/app/api/public/client/loyalty/me/route';
import { GET as activity } from '@/app/api/public/client/loyalty/activity/route';
import { GET as rewards } from '@/app/api/public/client/loyalty/rewards/route';
import { GET as inventory } from '@/app/api/public/client/inventory/route';
import { GET as store } from '@/app/api/public/client/store/route';
import { GET as referral } from '@/app/api/public/client/referral/route';
import { POST as profile } from '@/app/api/public/client/profile/route';
import { POST as buy } from '@/app/api/public/client/store/buy/route';
import { POST as redeem } from '@/app/api/public/client/loyalty/rewards/[rewardId]/redeem/route';
import { GET as inventoryItem } from '@/app/api/public/client/inventory/[inventoryId]/route';
import { GET as storeItem } from '@/app/api/public/client/store/items/[itemId]/route';
import { POST as mystery } from '@/app/api/public/client/store/open-box/route';
import { PATCH as clientUpdate } from '@/app/api/client/update/route';
import { GET as clientLookup } from '@/app/api/client/lookup/route';

describe('CUT CLUB old public clientId routes fail closed once member wallets are enabled',()=>{
  it('never issues a synthetic referral code even when member wallets are disabled',async()=>{
    vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','false');
    const response=await (referral as unknown as ()=>Promise<Response>)();
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
  beforeEach(()=>vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','true'));
  afterEach(()=>vi.unstubAllEnvs());
  it.each([
    ['balance',balance],['activity',activity],['rewards',rewards],
    ['inventory',inventory],['store',store],['referral',referral],
    ['coins-buy',buy],['open-box',mystery],['legacy-redeem',redeem],['client-update',clientUpdate],['client-lookup',clientLookup],
  ])('%s cannot read/mutate by guessing a customer id or phone',async(_name,handler)=>{
    // There must be no database connection, auth bypass or runtime side effect.
    // The retired route ignores all untrusted input and returns 403 immediately.
    const response=await (handler as unknown as ()=>Promise<Response>)();
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(await response.json()).toEqual({ok:false,code:'CUT_CLUB_VERIFIED_SESSION_REQUIRED'});
  });

  // The phone profile answers from the verified member session, not from the request body, so it
  // needs a request object. Any caller it cannot verify gets the same 403 as the retired routes.
  it('refuses the phone profile without a verified member session',async()=>{
    const response=await profile(new NextRequest('https://casher.test/api/public/client/profile',{
      method:'POST',
      body:JSON.stringify({phone:'01012345678',clientId:1}),
    }));
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(await response.json()).toEqual({ok:false,code:'CUT_CLUB_VERIFIED_SESSION_REQUIRED'});
  });

  it('refuses the phone profile even when member wallets are switched off',async()=>{
    vi.stubEnv('CUT_CLUB_MEMBER_WALLET_ENABLED','false');
    const response=await profile(new NextRequest('https://casher.test/api/public/client/profile',{
      method:'POST',
      body:JSON.stringify({phone:'01012345678'}),
    }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ok:false,code:'CUT_CLUB_VERIFIED_SESSION_REQUIRED'});
  });

  it('never takes the customer identity from the request',()=>{
    const source=fs.readFileSync(path.join(process.cwd(),'src/app/api/public/client/profile/route.ts'),'utf8');
    expect(source).not.toContain('req.json()');
    expect(source).not.toContain('searchParams');
    expect(source).toContain("headers.get('x-cut-club-session')");
    expect(source).toContain('secureBffKey');
  });

  // Dynamic-segment routes destructure `params` in their signature, so they are invoked with a
  // minimal context instead of no arguments.
  it.each([
    ['inventory-item', () => inventoryItem({} as never, { params: Promise.resolve({ inventoryId: '1' }) })],
    ['store-item', () => storeItem({} as never, { params: Promise.resolve({ itemId: '1' }) })],
  ])('%s cannot read by guessing a customer id', async (_name, call) => {
    const response = await call();
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(await response.json()).toEqual({ok:false,code:'CUT_CLUB_VERIFIED_SESSION_REQUIRED'});
  });
});
