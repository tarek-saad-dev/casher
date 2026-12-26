// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ReferralProgramBuilder from '@/components/cut-club/ReferralProgramBuilder';
import ReferralProgramAnalyticsPanel from '@/components/cut-club/ReferralProgramAnalyticsPanel';
import ReferralProgramReviewPanel from '@/components/cut-club/ReferralProgramReviewPanel';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
function edit(label:string,value:string){fireEvent.change(screen.getByLabelText(label),{target:{value}});}
function run(){fireEvent.click(screen.getByRole('button',{name:'حساب المحاكاة'}));}
describe('referral program builder (local simulation)',()=>{
  it('calculates the monthly deltas with the real rules engine and no HTTP calls',()=>{
    const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
    render(<ReferralProgramBuilder/>);
    run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('20 جنيه رصيد');
    edit('الإحالات السابقة في نفس الشهر','1');
    expect(screen.queryByTestId('referral-simulation-result')).toBeNull();
    run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('25 جنيه رصيد');
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('45 جنيه رصيد');
    edit('الإحالات السابقة في نفس الشهر','2');run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('30 جنيه رصيد');
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('75 جنيه رصيد');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('applies eligibility and rejects invalid tier rules',()=>{
    render(<ReferralProgramBuilder/>);
    edit('معرّفات الفروع (بفواصل)','2');run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('غير مؤهل');
    edit('فرع العملية','2');run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('مؤهل في المحاكاة');
    edit('إجمالي المكافأة للمستوى 2','10');run();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('referral-simulation-result')).toBeNull();
  });
  it('switches to original preset and denies self-referral',()=>{
    render(<ReferralProgramBuilder/>);
    fireEvent.click(screen.getByRole('button',{name:'قالب 50% / 20%'}));run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('20% قسيمة');
    fireEvent.click(screen.getByLabelText('إحالة ذاتية'));run();
    expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('غير مؤهل');
  });
});

describe('draft persistence UI',()=>{
  const id='12345678-1234-1234-1234-123456789abc';
  it('saves explicitly, updates expected version, and never publishes',async()=>{
    let version=0;
    const fetch=vi.fn(async(_url:string,init:RequestInit)=>{
      const payload=JSON.parse(String(init.body));
      return {ok:true,json:async()=>({ok:true,draft:{programId:id,version:++version,name:payload.name,rules:payload.rules}})};
    });
    vi.stubGlobal('fetch',fetch);render(<ReferralProgramBuilder/>);
    edit('اسم البرنامج','تحدي ديسمبر');
    fireEvent.click(screen.getByRole('button',{name:'حفظ المسودة'}));
    await waitFor(()=>expect(screen.getByTestId('draft-save-notice')).toHaveTextContent('الإصدار 1'));
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({programId:null,expectedVersion:0,name:'تحدي ديسمبر'});
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).rules).not.toHaveProperty('enabled');
    edit('خصم المدعو (%)','30');
    fireEvent.click(screen.getByRole('button',{name:'حفظ إصدار جديد'}));
    await waitFor(()=>expect(screen.getByTestId('draft-save-notice')).toHaveTextContent('الإصدار 2'));
    expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toMatchObject({programId:id,expectedVersion:1,rules:{friendDiscountBps:3000}});
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('blocks ambiguous save retries, preserving unsaved values',async()=>{
    const fetch=vi.fn().mockRejectedValue(new Error('network lost'));
    vi.stubGlobal('fetch',fetch);render(<ReferralProgramBuilder/>);
    edit('اسم البرنامج','draft');fireEvent.click(screen.getByRole('button',{name:'حفظ المسودة'}));
    await waitFor(()=>expect(screen.getByTestId('draft-save-notice')).toHaveTextContent('غير مؤكدة'));
    expect(screen.getByRole('button',{name:'حفظ المسودة'})).toBeDisabled();
    expect(screen.getByLabelText('اسم البرنامج')).toHaveValue('draft');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('loads a saved rule and asks before replacing unsaved edits',async()=>{
    const fetch=vi.fn(async()=>({ok:true,json:async()=>({ok:true,hasMore:false,rows:[{
      programId:id,version:4,name:'Saved',rules:{priority:0,startsAtUtc:'2026-12-01T12:30:45.123Z',endsAtUtc:null,timeZone:'Africa/Cairo',
        inviteeAudience:'NEW',inactiveDays:90,referrerSegments:[],inviteeSegments:[],branchIds:[],serviceIds:[],
        minimumInvoiceMinor:100,friendDiscountBps:3000,reward:{kind:'PER_REFERRAL',unit:'VOUCHER_BPS',amount:2500}}
    }]})}));
    vi.stubGlobal('fetch',fetch);render(<ReferralProgramBuilder/>);
    edit('اسم البرنامج','unsaved');fireEvent.click(screen.getByRole('button',{name:'تحميل المسودات'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:'فتح Saved'})).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button',{name:'فتح Saved'}));
    expect(screen.getByLabelText('اسم البرنامج')).toHaveValue('unsaved');
    fireEvent.click(screen.getByRole('button',{name:'استبدال التعديلات'}));
    expect(screen.getByLabelText('اسم البرنامج')).toHaveValue('Saved');
    expect(screen.getByLabelText('خصم المدعو (%)')).toHaveValue(30);
    expect(screen.getByRole('button',{name:'حفظ إصدار جديد'})).toBeDisabled();
  });
});

describe('reward budget controls',()=>{
 it('blocks a whole milestone when its incremental award exceeds the configured cap',()=>{
  render(<ReferralProgramBuilder/>);
  edit('ميزانية المكافآت الإجمالية (جنيه رصيد)','70');
  edit('الإحالات السابقة في نفس الشهر','2');
  edit('إحالات البرنامج السابقة','2');
  edit('إحالات العميل السابقة عبر الإصدارات','2');
  edit('مكافآت البرنامج السابقة (جنيه رصيد)','45');
  edit('مكافآت العميل السابقة (جنيه رصيد)','45');
  run();
  expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('ميزانية المكافآت المتبقية لا تكفي');
  edit('ميزانية المكافآت الإجمالية (جنيه رصيد)','75');run();
  expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('30 جنيه رصيد');
  expect(screen.getByTestId('referral-simulation-result')).toHaveTextContent('75 جنيه رصيد');
 });
});

describe('program analytics panel (isolated DOM)',()=>{
 const id='12345678-1234-1234-1234-123456789abc';
 const fmt=new Intl.NumberFormat('ar-EG-u-nu-latn');
 const group={version:1,unit:'CREDIT_MINOR',grossClaims:3,distinctReferrers:1,appliedClaims:2,reversedClaims:1,positiveAwards:3,grossRewardMinor:7500,grossCoins:null,voucherAllocations:null};
 const report={programId:id,monthKey:'2026-12',grossClaims:3,appliedClaims:2,reversedClaims:1,reversalRateBps:3333,financiallyEnabled:false,groups:[group]};
 const response=(r:unknown)=>({ok:true,json:async()=>({ok:true,report:r})});
 const select=(month:string)=>edit('شهر البرنامج',month);
 const submit=()=>fireEvent.click(screen.getByRole('button',{name:'عرض التقرير'}));
 it('loads only on demand, labels issuance distinctly and clears old data',async()=>{
  const fetch=vi.fn().mockResolvedValue(response(report));
  vi.stubGlobal('fetch',fetch);render(<ReferralProgramAnalyticsPanel programId={id}/>);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:'عرض التقرير'})).toBeDisabled();
  select('2026-12');expect(fetch).not.toHaveBeenCalled();submit();
  await waitFor(()=>expect(screen.getByText(fmt.format(75)+' ج.م ترويجي')).toBeInTheDocument());
  expect(fetch.mock.calls[0][0]).toBe('/api/admin/cut-club/referrals/programs/analytics?programId='+id+'&month=2026-12');
  expect(fetch.mock.calls[0][1]).toMatchObject({cache:'no-store',credentials:'same-origin'});
  select('2027-01');expect(screen.queryByRole('table')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it('does not display results from an aborted prior month',async()=>{
  let resolveOld!:(value:unknown)=>void;
  const old=new Promise<unknown>(resolve=>{resolveOld=resolve;});
  const next={...report,monthKey:'2027-01',grossClaims:0,appliedClaims:0,reversedClaims:0,reversalRateBps:null,groups:[]};
  const fetch=vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(response(next));
  vi.stubGlobal('fetch',fetch);render(<ReferralProgramAnalyticsPanel programId={id}/>);
  select('2026-12');submit();const signal=fetch.mock.calls[0][1].signal as AbortSignal;
  select('2027-01');expect(signal.aborted).toBe(true);submit();
  await waitFor(()=>expect(screen.getByText('لا توجد إحالات مسجلة في هذه الفترة.')).toBeInTheDocument());
  await act(async()=>{resolveOld(response(report));await old;});
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByText('لا توجد إحالات مسجلة في هذه الفترة.')).toBeInTheDocument();
 });
 it('does not replace unavailable or mismatched data with invented zeroes',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:false,status:503}).mockResolvedValueOnce(response({...report,programId:'other'}));
  vi.stubGlobal('fetch',fetch);render(<ReferralProgramAnalyticsPanel programId={id}/>);
  select('2026-12');submit();
  await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('غير مفعلة'));
  expect(screen.queryByRole('table')).toBeNull();
  submit();await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('تعذر تحميل تقرير صالح'));
  expect(screen.queryByRole('table')).toBeNull();
 });
 it('aborts an in-flight request when its saved-program panel unmounts',()=>{
  const fetch=vi.fn().mockReturnValue(new Promise(()=>{}));
  vi.stubGlobal('fetch',fetch);const view=render(<ReferralProgramAnalyticsPanel programId={id}/>);
  select('2026-12');submit();const signal=fetch.mock.calls[0][1].signal as AbortSignal;
  view.unmount();expect(signal.aborted).toBe(true);
 });
});

describe('activity review panel (isolated DOM)',()=>{
 const id='12345678-1234-1234-1234-123456789abc',month='2026-12';
 const flagged={referrerId:210,grossClaims:3,reversedClaims:0,peakUtcDayClaims:3,reversalRateBps:0,signals:['DAILY_REFERRAL_BURST'],reviewOnly:true};
 const report={programId:id,monthKey:month,reviewedReferrers:1,flagged:[flagged],reviewOnly:true,financiallyEnabled:false};
 const response=(review:unknown)=>({ok:true,json:async()=>({ok:true,review})});
 const inputs=(percent='40')=>{
  edit('أقل عدد إحالات لقياس الاسترجاع','2');
  edit('حد نسبة الاسترجاع (%)',percent);
  edit('حد الإحالات في يوم UTC واحد','3');
 };
 const submit=()=>fireEvent.click(screen.getByRole('button',{name:'فحص الفترة'}));
 it('requires explicit limits and converts percent to exact basis points',async()=>{
  const fetch=vi.fn().mockResolvedValue(response(report));vi.stubGlobal('fetch',fetch);
  render(<ReferralProgramReviewPanel programId={id} monthKey={month}/>);
  expect(fetch).not.toHaveBeenCalled();expect(screen.getByRole('button',{name:'فحص الفترة'})).toBeDisabled();
  inputs('40.25');expect(fetch).not.toHaveBeenCalled();submit();
  await waitFor(()=>expect(screen.getByText('تركيز الإحالات في يوم واحد')).toBeInTheDocument());
  const url=new URL(fetch.mock.calls[0][0],'https://ops.test');
  expect(Object.fromEntries(url.searchParams)).toEqual({programId:id,month,minimumClaims:'2',reversalRateBps:'4025',dailyBurstClaims:'3'});
  expect(fetch.mock.calls[0][1]).toMatchObject({cache:'no-store',credentials:'same-origin'});
  expect(screen.getByText('210')).toBeInTheDocument();
  expect(screen.getByText(/لا تثبت الاحتيال ولا توقف المكافآت/)).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it('clears evidence when thresholds change and rejects stale responses',async()=>{
  let resolveOld!:(value:unknown)=>void;
  const old=new Promise<unknown>(resolve=>{resolveOld=resolve;});
  const fetch=vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(response({...report,flagged:[]}));
  vi.stubGlobal('fetch',fetch);render(<ReferralProgramReviewPanel programId={id} monthKey={month}/>);
  inputs();submit();const signal=fetch.mock.calls[0][1].signal as AbortSignal;
  edit('حد الإحالات في يوم UTC واحد','4');expect(signal.aborted).toBe(true);submit();
  await waitFor(()=>expect(screen.getByText('لا توجد مؤشرات وفق الحدود المختارة.')).toBeInTheDocument());
  await act(async()=>{resolveOld(response(report));await old;});
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByText('لا توجد مؤشرات وفق الحدود المختارة.')).toBeInTheDocument();
 });
 it('rejects disabled and mismatched reports instead of showing a clean cohort',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce({ok:false,status:503}).mockResolvedValueOnce(response({...report,monthKey:'2026-11'}));
  vi.stubGlobal('fetch',fetch);render(<ReferralProgramReviewPanel programId={id} monthKey={month}/>);
  inputs();submit();await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('غير مفعلة'));
  submit();await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('تعذر تحميل نتائج مراجعة صالحة'));
  expect(screen.queryByText('لا توجد مؤشرات وفق الحدود المختارة.')).toBeNull();
 });
 it('aborts on unmount and refuses out-of-range percentages',()=>{
  const fetch=vi.fn().mockReturnValue(new Promise(()=>{}));vi.stubGlobal('fetch',fetch);
  const view=render(<ReferralProgramReviewPanel programId={id} monthKey={month}/>);
  inputs('100.01');expect(screen.getByRole('button',{name:'فحص الفترة'})).toBeDisabled();
  for(const invalid of ['0','-1','1e2','1.001','abc']){
   edit('حد نسبة الاسترجاع (%)',invalid);
   expect(screen.getByRole('button',{name:'فحص الفترة'})).toBeDisabled();
  }
  expect(fetch).not.toHaveBeenCalled();
  edit('حد نسبة الاسترجاع (%)','0.01');submit();
  expect(new URL(fetch.mock.calls[0][0],'https://ops.test').searchParams.get('reversalRateBps')).toBe('1');
  const signal=fetch.mock.calls[0][1].signal as AbortSignal;view.unmount();expect(signal.aborted).toBe(true);
 });
});
