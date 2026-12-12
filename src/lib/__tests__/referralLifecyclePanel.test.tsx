// @vitest-environment happy-dom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ReferralLifecyclePanel from '@/components/cut-club/ReferralLifecyclePanel';
const id='12345678-1234-1234-1234-123456789abc';
const response=(event:unknown=null,phase='DRAFT',latestDraftVersion=2)=>({ok:true,json:async()=>({ok:true,programId:id,event,phase,latestDraftVersion,financiallyEnabled:false})});
const click=(name:string)=>fireEvent.click(screen.getByRole('button',{name}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe('administrative lifecycle panel',()=>{
 it('loads only explicitly and confirms immutable version approval',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response()).mockResolvedValueOnce(response({revision:1,programVersion:2,state:'APPROVED'},'SCHEDULED'));
  vi.stubGlobal('fetch',fetch);render(<ReferralLifecyclePanel programId={id} version={2}/>);
  expect(fetch).not.toHaveBeenCalled();click('تحديث حالة البرنامج');
  await waitFor(()=>expect(screen.getByTestId('referral-lifecycle-state')).toHaveTextContent('مسودة'));
  click('اعتماد الإصدار إداريًا');expect(fetch).toHaveBeenCalledTimes(1);
  click('تأكيد الإجراء الإداري');
  await waitFor(()=>expect(screen.getByTestId('referral-lifecycle-state')).toHaveTextContent('مجدول'));
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({programId:id,expectedRevision:0,programVersion:2,action:'APPROVE'});
  expect(screen.getByTestId('referral-lifecycle-state')).toHaveTextContent('التشغيل المالي: غير مفعّل');
 });
 it('pauses the approved version rather than the newer draft',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response({revision:4,programVersion:1,state:'APPROVED'},'IN_WINDOW')).mockResolvedValueOnce(response({revision:5,programVersion:1,state:'PAUSED'},'PAUSED'));
  vi.stubGlobal('fetch',fetch);render(<ReferralLifecyclePanel programId={id} version={2}/>);
  click('تحديث حالة البرنامج');await waitFor(()=>expect(screen.getByRole('button',{name:'إيقاف مؤقت'})).toBeInTheDocument());
  click('إيقاف مؤقت');click('تأكيد الإجراء الإداري');
  await waitFor(()=>expect(screen.getByRole('button',{name:'استئناف'})).toBeInTheDocument());
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({programVersion:1,expectedRevision:4,action:'PAUSE'});
 });
 it('disables changes on stale or uncertain responses',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response(null,'DRAFT',3)).mockResolvedValueOnce(response()).mockRejectedValueOnce(Error('lost'));
  vi.stubGlobal('fetch',fetch);render(<ReferralLifecyclePanel programId={id} version={2}/>);
  click('تحديث حالة البرنامج');await waitFor(()=>expect(screen.getByTestId('referral-lifecycle-notice')).toHaveTextContent('إصدار أحدث'));
  expect(screen.queryByRole('button',{name:'اعتماد الإصدار إداريًا'})).toBeNull();
  click('تحديث حالة البرنامج');await waitFor(()=>expect(screen.getByRole('button',{name:'اعتماد الإصدار إداريًا'})).toBeInTheDocument());
  click('اعتماد الإصدار إداريًا');click('تأكيد الإجراء الإداري');
  await waitFor(()=>expect(screen.getByTestId('referral-lifecycle-notice')).toHaveTextContent('غير مؤكدة'));
  expect(screen.queryByRole('button',{name:'اعتماد الإصدار إداريًا'})).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
 });
});
