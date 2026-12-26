// @vitest-environment happy-dom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import {EmployeeExpensePolicyControl} from '../EmployeeExpensePolicyControl';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('employee expense switch',()=>{
  it('shows the saved permission and updates it only after the server accepts',async()=>{
    const fetchMock=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({employeeId:5,allowExpenses:true})})
      .mockResolvedValueOnce({ok:true,json:async()=>({employeeId:5,allowExpenses:false})})
      .mockResolvedValueOnce({ok:false,json:async()=>({error:'تعذر حفظ السياسة'})})
      .mockResolvedValueOnce({ok:true,json:async()=>({employeeId:5,allowExpenses:true})});
    vi.stubGlobal('fetch',fetchMock);
    render(<EmployeeExpensePolicyControl employeeId={5}/>);
    fireEvent.click(await screen.findByRole('button',{name:'إيقاف المصروفات'}));
    await screen.findByText('المصروفات موقوفة');
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({allowExpenses:false}));
    fireEvent.click(screen.getByRole('button',{name:'السماح بالمصروفات'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toBe('تعذر حفظ السياسة'));
    expect(screen.getByText('المصروفات موقوفة')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'السماح بالمصروفات'}));
    await screen.findByText('مسموح بالمصروفات');
  });
});
