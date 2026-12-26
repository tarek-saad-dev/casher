// @vitest-environment happy-dom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import PosReferrerFinder,{parseReferrerMatches,referrerQueryReady} from '@/components/pos/PosReferrerFinder';
import PosReferralPreview from '@/components/pos/PosReferralPreview';

const CODE='CUT-ABCDEF0123456789ABCDEF01';
const fetchMock=vi.fn();
beforeEach(()=>{fetchMock.mockReset();vi.stubGlobal('fetch',fetchMock);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const answer=(body:unknown,ok=true)=>({ok,json:async()=>body});

describe('referrer finder on the invoice',()=>{
  it('only searches a full enough phone or name',()=>{
    expect(referrerQueryReady('0100')).toBe(false);
    expect(referrerQueryReady('01001234')).toBe(true);
    expect(referrerQueryReady('سيف')).toBe(true);
    expect(referrerQueryReady('سي')).toBe(false);
  });

  it('keeps only well formed matches',()=>{
    expect(parseReferrerMatches({ok:true,matches:[{clientId:5,name:'سيف',phoneLast4:'4567',code:CODE},{clientId:'x'},{clientId:6,name:'عمر',phoneLast4:'12',code:'bad'}]}))
      .toEqual([{clientId:5,name:'سيف',phoneLast4:'4567',code:CODE,canActivate:false},{clientId:6,name:'عمر',phoneLast4:null,code:null,canActivate:false}]);
    expect(parseReferrerMatches({ok:false})).toBeNull();
  });

  it('finds the friend by phone and hands over their code on a tap',async()=>{
    fetchMock.mockResolvedValue(answer({ok:true,matches:[{clientId:5,name:'سيف',phoneLast4:'4567',code:CODE},{clientId:6,name:'عمر',phoneLast4:'1111',code:null}]}));
    const onPick=vi.fn();
    render(<PosReferrerFinder clientId={9} onPick={onPick}/>);
    fireEvent.change(screen.getByTestId('referrer-search-input'),{target:{value:'01001234567'}});
    await waitFor(()=>expect(screen.getAllByTestId('referrer-result')).toHaveLength(2));
    expect(String(fetchMock.mock.calls[0][0])).toContain('clientId=9');
    expect(screen.getAllByTestId('referrer-result')[1]).toBeDisabled();
    fireEvent.click(screen.getAllByTestId('referrer-result')[0]);
    expect(onPick).toHaveBeenCalledWith(CODE,'سيف');
  });

  it('issues the code of an old customer with a paid visit, then picks them',async()=>{
    fetchMock.mockImplementation(async(url:string,init?:RequestInit)=>String(url).includes('referrer-activate')
      ?answer({ok:true,clientId:6,code:CODE})
      :answer({ok:true,matches:[{clientId:6,name:'عمر',phoneLast4:'1111',code:null,canActivate:true}]}));
    const onPick=vi.fn();
    render(<PosReferrerFinder clientId={9} onPick={onPick}/>);
    fireEvent.change(screen.getByTestId('referrer-search-input'),{target:{value:'عمر'}});
    await waitFor(()=>expect(screen.getByTestId('referrer-result')).toBeEnabled());
    fireEvent.click(screen.getByTestId('referrer-result'));
    await waitFor(()=>expect(onPick).toHaveBeenCalledWith(CODE,'عمر'));
    const post=fetchMock.mock.calls.find(c=>String(c[0]).includes('referrer-activate'));
    expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({clientId:6});
  });

  it('explains when the friend has no paid visit yet',async()=>{
    fetchMock.mockImplementation(async(url:string)=>String(url).includes('referrer-activate')
      ?answer({ok:false,code:'PAID_VISIT_REQUIRED'},false)
      :answer({ok:true,matches:[{clientId:6,name:'عمر',phoneLast4:'1111',code:null,canActivate:true}]}));
    const onPick=vi.fn();
    render(<PosReferrerFinder clientId={9} onPick={onPick}/>);
    fireEvent.change(screen.getByTestId('referrer-search-input'),{target:{value:'عمر'}});
    await waitFor(()=>expect(screen.getByTestId('referrer-result')).toBeEnabled());
    fireEvent.click(screen.getByTestId('referrer-result'));
    await waitFor(()=>expect(screen.getByTestId('referrer-activate-error')).toHaveTextContent('زيارة مدفوعة'));
    expect(onPick).not.toHaveBeenCalled();
  });

  it('says so when nobody matches',async()=>{
    fetchMock.mockResolvedValue(answer({ok:true,matches:[]}));
    render(<PosReferrerFinder clientId={null} onPick={()=>{}}/>);
    fireEvent.change(screen.getByTestId('referrer-search-input'),{target:{value:'كريم'}});
    await waitFor(()=>expect(screen.getByTestId('referrer-no-match')).toBeInTheDocument());
    expect(String(fetchMock.mock.calls[0][0])).not.toContain('clientId');
  });
});

describe('referral card uses the friend search and the code on record',()=>{
  it('picking the friend fills the code and checks it, with no typing',async()=>{
    fetchMock.mockImplementation(async(url:string)=>String(url).includes('referrer-search')
      ?answer({ok:true,matches:[{clientId:5,name:'سيف',phoneLast4:'4567',code:CODE}]})
      :answer({ok:true,previewOnly:true,eligible:true,reason:null,discountPercent:50}));
    const onApply=vi.fn();
    render(<PosReferralPreview clientId={9} findReferrer onApply={onApply} canApply/>);
    expect(screen.getByTestId('referral-show-code')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('referrer-search-input'),{target:{value:'01001234567'}});
    await waitFor(()=>expect(screen.getByTestId('referrer-result')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('referrer-result'));
    expect(screen.getByTestId('referral-code-input')).toHaveValue(CODE);
    expect(screen.getByTestId('referral-referrer-name')).toHaveTextContent('سيف');
    await waitFor(()=>expect(fetchMock.mock.calls.some(c=>String(c[0]).includes('/api/pos/referrals/preview'))).toBe(true));
    // Picking the friend is the apply: no second press once the check says yes.
    await waitFor(()=>expect(onApply).toHaveBeenCalledWith(CODE,9));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('does not apply by itself when the invoice blocks it, and says why',async()=>{
    fetchMock.mockImplementation(async(url:string)=>String(url).includes('referrer-search')
      ?answer({ok:true,matches:[{clientId:5,name:'سيف',phoneLast4:'4567',code:CODE}]})
      :answer({ok:true,previewOnly:true,eligible:true,reason:null,discountPercent:50}));
    const onApply=vi.fn();
    render(<PosReferralPreview clientId={9} findReferrer onApply={onApply} canApply={false} blockReason="شيل الخصم اليدوي الأول"/>);
    fireEvent.change(screen.getByTestId('referrer-search-input'),{target:{value:'01001234567'}});
    await waitFor(()=>expect(screen.getByTestId('referrer-result')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('referrer-result'));
    await waitFor(()=>expect(screen.getByTestId('referral-apply-button')).toBeDisabled());
    expect(onApply).not.toHaveBeenCalled();
  });

  it('a typed code still waits for the apply press',async()=>{
    fetchMock.mockResolvedValue(answer({ok:true,previewOnly:true,eligible:true,reason:null,discountPercent:50}));
    const onApply=vi.fn();
    render(<PosReferralPreview clientId={9} onApply={onApply} canApply/>);
    fireEvent.change(screen.getByTestId('referral-code-input'),{target:{value:CODE}});
    await waitFor(()=>expect(screen.getByTestId('referral-apply-button')).toBeEnabled());
    expect(onApply).not.toHaveBeenCalled();
  });

  it('fills in the friend code already saved on the customer record',()=>{
    fetchMock.mockResolvedValue(answer({ok:true,previewOnly:true,eligible:true,reason:null,discountPercent:50}));
    render(<PosReferralPreview clientId={9} findReferrer suggestedCode={CODE.toLowerCase()}/>);
    expect(screen.getByTestId('referral-code-input')).toHaveValue(CODE);
    expect(screen.getByTestId('referral-from-record')).toBeInTheDocument();
    expect(screen.queryByTestId('pos-referrer-finder')).not.toBeInTheDocument();
  });

  it('ignores a saved code that is not a CUT CLUB code',()=>{
    render(<PosReferralPreview clientId={9} findReferrer suggestedCode="AHMED"/>);
    expect(screen.getByTestId('referral-code-input')).toHaveValue('');
    expect(screen.getByTestId('pos-referrer-finder')).toBeInTheDocument();
  });
});
