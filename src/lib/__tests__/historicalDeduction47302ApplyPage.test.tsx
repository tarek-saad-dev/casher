// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import HistoricalCorrectionPage from '@/app/admin/hr/employee-ledger/correction-47302/page';

const preview={status:'preview',branchId:1,employeeId:2,deductionLedgerId:10,advanceLedgerId:11,
  originalDebitsCents:[2000,1500],correctedDebitCents:1500,beforeBalanceCents:100000,afterBalanceCents:102000,
  employeeBalanceIncreaseCents:2000,treasuryOutgoingCents:1500,treasuryIncomingCents:1500,expectedFingerprint:'a'.repeat(64),applyEnabled:false};
const json=(data:object,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('historical correction operator page',()=>{
  it('never submits if the server approval gate is off',async()=>{
    const fetchMock=vi.fn(async()=>json(preview));vi.stubGlobal('fetch',fetchMock);
    render(<HistoricalCorrectionPage/>);
    await screen.findByText('التطبيق غير مفعل');
    expect(screen.queryByRole('button',{name:'تطبيق التصحيح'})).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('submits the exact signed preview only after explicit confirmation',async()=>{
    const fetchMock=vi.fn().mockResolvedValueOnce(json({...preview,applyEnabled:true})).mockResolvedValueOnce(json({status:'corrected',afterBalanceCents:102000}));
    vi.stubGlobal('fetch',fetchMock);
    render(<HistoricalCorrectionPage/>);
    const apply=await screen.findByRole('button',{name:'تطبيق التصحيح'});
    fireEvent.change(screen.getByLabelText('بصمة مراجعة الشركاء'),{target:{value:'b'.repeat(64)}});
    fireEvent.change(screen.getByLabelText('سبب التصحيح'),{target:{value:'Fixture reviewed correction'}});
    expect((apply as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('أقر بمراجعة التصحيح'));
    fireEvent.click(apply);
    await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url,init]=fetchMock.mock.calls[1];
    expect(url).toBe('/api/admin/hr/employee-ledger/correction-47302');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({expectedBranchId:1,employeeId:2,deductionLedgerId:10,advanceLedgerId:11,
      expectedFingerprint:'a'.repeat(64),partnerReviewFingerprint:'b'.repeat(64),reason:'Fixture reviewed correction',confirmation:'APPLY_47302_DEBIT_35_TO_15'});
    await screen.findByText('تم التصحيح وتسجيل التدقيق');
  });
});
