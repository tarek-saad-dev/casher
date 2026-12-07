// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ReferralProgramBuilder from '@/components/cut-club/ReferralProgramBuilder';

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
