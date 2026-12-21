'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {ConfirmDialog} from '@/components/shared/ConfirmDialog';
type Row={EmpID:number;EmpName:string;Job:string|null;LoginName:string|null;IsEnabled:boolean|null};
export default function EmployeePortalAccountsPanel(){
 const [rows,setRows]=useState<Row[]>([]);
 const [password,setPassword]=useState('');
 const [busy,setBusy]=useState(false);
 const [resettingEmpId,setResettingEmpId]=useState<number|null>(null);
 const [message,setMessage]=useState('');
 const [issued,setIssued]=useState<{name:string;username:string;password:string}|null>(null);
 const [resetTarget,setResetTarget]=useState<Row|null>(null);
 const resetLock=useRef(false);
 const load=useCallback(async()=>{const r=await fetch('/api/admin/hr/employee-portal-accounts');if(r.ok){const data=await r.json();setRows(data.employees||[]);}else setMessage('تعذر عرض الحسابات؛ يلزم صلاحية الإدارة أو تشغيل Migration');},[]);
 useEffect(()=>{void load();},[load]);
 function requestReset(emp:Row){
  if(!emp.LoginName||!emp.IsEnabled||busy||resetLock.current||issued)return;
  setResetTarget(emp);
 }
 async function resetOne(emp:Row){
  if(!emp.LoginName||!emp.IsEnabled||busy||resetLock.current||issued)return;
  resetLock.current=true;
  setResettingEmpId(emp.EmpID);setMessage('');
  try{
   const response=await fetch('/api/admin/hr/employee-portal-accounts/reset-password',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({empId:emp.EmpID,confirm:'RESET_EMPLOYEE_PASSWORD'})
   });
   const data=await response.json();
   if(!response.ok)throw new Error(data.error==='ACCOUNT_NOT_FOUND_OR_DISABLED'?'الحساب غير موجود أو غير مفعّل':data.error||'فشل إعادة تعيين كلمة المرور');
   if(typeof data.temporaryPassword!=='string'||!data.temporaryPassword)throw Error('تعذر استلام كلمة المرور المؤقتة. أعد التعيين إذا لزم الأمر.');
   setIssued({name:emp.EmpName,username:emp.LoginName,password:data.temporaryPassword});
   setMessage('تم إصدار كلمة مرور مؤقتة. سلّمها للموظف المعني بشكل آمن ثم أغلق العرض.');
  }catch(e){setMessage(e instanceof Error?e.message:'تعذر إعادة تعيين كلمة المرور');}
  finally{resetLock.current=false;setResettingEmpId(null);}
 }
 async function createAll(){
  if(busy||resetLock.current||issued)return;
  if(password.length===0){setMessage('اكتب كلمة مرور مبدئية');return;}
  setBusy(true);setMessage('');
  try{
   const r=await fetch('/api/admin/hr/employee-portal-accounts/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({temporaryPassword:password})});
   const d=await r.json();if(!r.ok)throw Error(d.error||'فشل إنشاء الحسابات');
   setPassword('');setMessage(`تم إنشاء ${d.count} حساب جديد. لازم كل موظف يغير الباسورد في أول دخول.`);
   await load();
  }catch(e){setMessage(e instanceof Error?e.message:'حدث خطأ');}finally{setBusy(false);}
 }
 return <section dir="rtl" className="space-y-5 p-5 rounded-xl border border-border">
  <h2 className="text-xl font-bold">بوابة الموظفين — حسابات الدخول</h2>
  <p className="text-sm text-muted-foreground">لكل موظف نشط حساب باسم مميز. كلمة المرور المؤقتة تنطبق على الحسابات الجديدة فقط ويجب تغييرها قبل عرض بيانات الرواتب.</p>
  <div className="flex flex-wrap items-end gap-3">
   <label className="text-sm">كلمة المرور المبدئية للحسابات الجديدة<input type="password" autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)} className="mt-2 block rounded-lg border border-border bg-background p-3" /></label>
   <button disabled={busy||resettingEmpId!==null||issued!==null||password.length===0} onClick={createAll} className="rounded-lg bg-primary text-primary-foreground px-4 py-3 disabled:opacity-50">إنشاء حسابات كل الموظفين النشطين غير المسجلين</button>
  </div>
  <p className="text-sm text-muted-foreground">إعادة تعيين كلمات المرور تتم لكل موظف بشكل مستقل، ولا تغيّر أسماء الدخول الحالية.</p>
  {issued&&<div role="region" aria-label="كلمة المرور المؤقتة" className="space-y-3 rounded-xl border border-border bg-card p-4"><p className="font-semibold">كلمة مرور مؤقتة — {issued.name}</p><p dir="ltr" className="break-all select-all font-mono text-sm">{issued.username}</p><p dir="ltr" className="break-all select-all font-mono text-lg">{issued.password}</p><p className="text-xs text-muted-foreground">لن تظهر مرة أخرى بعد إغلاق العرض. لا ترسلها في مجموعة أو تسجلها في ملف مشترك.</p><button type="button" onClick={()=>setIssued(null)} className="rounded-lg bg-primary px-4 py-2 text-primary-foreground">تم التسليم وإغلاق العرض</button></div>}
  {message&&<p role="status">{message}</p>}
  <div className="overflow-x-auto"><table className="w-full text-sm text-right"><thead><tr className="border-b border-border"><th className="p-3">الموظف</th><th className="p-3">الوظيفة</th><th className="p-3">اسم الدخول</th><th className="p-3">الحالة</th><th className="p-3">إجراءات</th></tr></thead><tbody>
   {rows.map(r=><tr key={r.EmpID} className="border-b border-border/50"><td className="p-3">{r.EmpName}</td><td className="p-3">{r.Job||'—'}</td><td className="p-3" dir="auto">{r.LoginName||'لم يُنشأ'}</td><td className="p-3">{r.LoginName?(r.IsEnabled?'مفعّل':'معطل'):'جديد'}</td><td className="p-3"><button type="button" disabled={busy||resettingEmpId!==null||issued!==null||!r.LoginName||!r.IsEnabled} onClick={()=>requestReset(r)} className="whitespace-nowrap rounded-lg border border-warning/50 px-3 py-2 text-xs font-semibold hover:bg-warning-soft disabled:cursor-not-allowed disabled:opacity-40">{resettingEmpId===r.EmpID?'جاري التعيين...':'إعادة تعيين كلمة السر'}</button></td></tr>)}
  </tbody></table></div>
  <p className="text-sm text-muted-foreground">رابط دخول الموظف: /employee-portal — الحسابات القديمة لا تتغير كلمة مرورها أثناء الإنشاء الجماعي.</p>
  <ConfirmDialog open={!!resetTarget} title={resetTarget?`إعادة تعيين كلمة مرور ${resetTarget.EmpName}؟`:''} description="سيتم إبطال جلساته الحالية وإصدار كلمة مؤقتة خاصة به، ويجب تغييرها بعد الدخول." destructive onConfirm={()=>{const emp=resetTarget;setResetTarget(null);if(emp)void resetOne(emp);}} onCancel={()=>setResetTarget(null)} />
 </section>;
}
