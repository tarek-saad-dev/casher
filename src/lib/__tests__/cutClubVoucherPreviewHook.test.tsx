// @vitest-environment happy-dom
import {act,renderHook,cleanup} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {useCutClubVoucherPreview} from '@/hooks/useCutClubVoucherPreview';
const base={key:'A',eligible:true,clientId:7,code:'CUT-AAAAAA',serviceId:39,originalPrice:200};
const ok=()=>new Response(JSON.stringify({serviceId:39,originalPrice:200}),{status:200});
function deferred<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('cashier voucher preview lifecycle',()=>{
  it('uses one request, rejects duplicate clicks, and supports immediate cancellation',async()=>{
    const late=deferred<Response>();const fetcher=vi.fn(()=>late.promise);vi.stubGlobal('fetch',fetcher);
    const {result}=renderHook(()=>useCutClubVoucherPreview(base));
    let first!:Promise<boolean>;
    act(()=>{first=result.current.preview();});
    expect(result.current.busy).toBe(true);
    await act(async()=>{expect(await result.current.preview()).toBe(false);});
    expect(fetcher).toHaveBeenCalledTimes(1);
    act(()=>result.current.cancel());
    expect(result.current.busy).toBe(false);
    expect(result.current.quote).toBeNull();
    await act(async()=>{late.resolve(ok());expect(await first).toBe(false);});
    expect(result.current.quote).toBeNull();
  });
  it('never revives a quote after customer/cart changes A to B to A, even if old fetch ignores abort',async()=>{
    const late=deferred<Response>();vi.stubGlobal('fetch',vi.fn().mockReturnValueOnce(late.promise).mockResolvedValueOnce(ok()));
    const {result,rerender}=renderHook(useCutClubVoucherPreview,{initialProps:base});
    let first!:Promise<boolean>;act(()=>{first=result.current.preview();});
    rerender({...base,key:'B',clientId:8});rerender(base);
    await act(async()=>{late.resolve(ok());expect(await first).toBe(false);});
    expect(result.current.quote).toBeNull();
    await act(async()=>{expect(await result.current.preview()).toBe(true);});
    expect(result.current.quote).toEqual({key:'A',serviceId:39,originalPrice:200});
    rerender({...base,eligible:false});rerender(base);
    expect(result.current.quote).toBeNull();
  });
  it('rejects wrong service or changed price and allows fresh verification',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({serviceId:39,originalPrice:201}),{status:200})).mockResolvedValueOnce(ok()));
    const {result}=renderHook(()=>useCutClubVoucherPreview(base));
    await act(async()=>{expect(await result.current.preview()).toBe(false);});
    expect(result.current.error?.message).toContain('السعر الحالي');
    expect(result.current.quote).toBeNull();
    await act(async()=>{expect(await result.current.preview()).toBe(true);});
    expect(result.current.error).toBeNull();
    expect(result.current.quote?.originalPrice).toBe(200);
  });
});
