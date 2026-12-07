// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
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
