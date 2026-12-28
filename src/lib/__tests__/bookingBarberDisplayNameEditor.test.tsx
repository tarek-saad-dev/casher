// @vitest-environment happy-dom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import EmployeeBookingDisplayNameEditor from '@/components/hr/EmployeeBookingDisplayNameEditor';
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('booking-only HR display names',()=>{
 it('edits aliases with expected values on dedicated route, never HR/payroll save',async()=>{
  const fetchMock=vi.fn().mockResolvedValueOnce(json({available:true,canonicalName:'اسم الموظف',nameAr:null,nameEn:'M.shaban'})).mockResolvedValueOnce(json({ok:true,nameAr:'اسم عرض',nameEn:'M.shaban'}));
  vi.stubGlobal('fetch',fetchMock);render(<EmployeeBookingDisplayNameEditor employeeId={17}/>);
  const ar=await screen.findByRole('textbox',{name:'اسم العرض بالعربية'});const en=screen.getByRole('textbox',{name:'اسم العرض بالإنجليزية'});expect(en).toHaveValue('M.shaban');
  fireEvent.change(ar,{target:{value:'اسم عرض'}});fireEvent.click(screen.getByRole('button',{name:'حفظ أسماء الحجز فقط'}));await screen.findByText('تم حفظ أسماء الحجز');
  expect(fetchMock.mock.calls[1][0]).toBe('/api/admin/employees/17/booking-display-names');expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({nameAr:'اسم عرض',nameEn:'M.shaban',expectedNameAr:null,expectedNameEn:'M.shaban'});
 });
 it('cannot offer write on missing migration',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(json({available:false})));render(<EmployeeBookingDisplayNameEditor employeeId={17}/>);
  await screen.findByText('تحتاج الأسماء إلى الترحيل المعتمد.');expect(screen.queryByRole('button',{name:'حفظ أسماء الحجز فقط'})).not.toBeInTheDocument();
 });
});
