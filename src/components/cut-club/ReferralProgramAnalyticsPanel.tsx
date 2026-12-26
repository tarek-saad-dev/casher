'use client';
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import ReferralProgramReviewPanel from './ReferralProgramReviewPanel';
import {parseProgramAnalyticsResponse,type ProgramAnalyticsReport} from '@/lib/referrals/programAnalyticsContract';
const fmt=new Intl.NumberFormat('ar-EG-u-nu-latn');
export default function ReferralProgramAnalyticsPanel({programId}:{programId:string}){
 const [month,setMonth]=useState('');
 const [report,setReport]=useState<ProgramAnalyticsReport|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>pending.current?.abort(),[]);
 function clear(next:string){pending.current?.abort();setMonth(next);setReport(null);setError('');setLoading(false);}
 async function load(){
  pending.current?.abort();const controller=new AbortController();pending.current=controller;
  setReport(null);setError('');setLoading(true);
  try{
   const q=new URLSearchParams({programId,month});
   const r=await fetch('/api/admin/cut-club/referrals/programs/analytics?'+q,{cache:'no-store',credentials:'same-origin',signal:controller.signal});
   if(!r.ok)throw Error(r.status===503?'DISABLED':'UNAVAILABLE');
   const result=parseProgramAnalyticsResponse(await r.json(),programId,month);
   if(!controller.signal.aborted)setReport(result);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error&&e.message==='DISABLED'?'تقارير البرامج غير متاحة أو غير مفعلة حاليًا.':'تعذر تحميل تقرير صالح لهذا البرنامج.');}
  finally{if(!controller.signal.aborted)setLoading(false);}
 }
 return <section aria-label="أداء برنامج الإحالات" className="space-y-3 rounded-xl border p-4" dir="rtl">
  <h2 className="font-semibold">أداء البرنامج</h2>
  <p className="text-sm text-muted-foreground">إجمالي المكافآت المصدرة قبل الاستهلاك؛ ليست تكلفة فعلية أو رصيدًا متاحًا. الحالات الحالية لفترة الإحالة المسجلة.</p>
  <form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();void load();}}>
   <label className="space-y-1"><span className="text-sm">شهر البرنامج</span><Input type="month" value={month} onChange={e=>clear(e.target.value)} required/></label>
   <Button type="submit" disabled={loading||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith('0000')}>عرض التقرير</Button>
  </form>
  {loading&&<p role="status">جاري تحميل التقرير…</p>}
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  {report&&<>
   <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
    {([['إجمالي الإحالات',fmt.format(report.grossClaims)],['ناجحة',fmt.format(report.appliedClaims)],['مسترجعة',fmt.format(report.reversedClaims)],['نسبة الاسترجاع',report.reversalRateBps===null?'—':fmt.format(report.reversalRateBps/100)+'%']]).map(([label,value])=><div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-semibold">{value}</p></div>)}
   </div>
   {report.groups.length===0?<p>لا توجد إحالات مسجلة في هذه الفترة.</p>:<div className="overflow-x-auto"><table className="w-full min-w-[30rem] text-sm text-right"><thead><tr>{['الإصدار','الإحالات','أصحاب الأكواد','المكافآت المصدرة'].map(h=><th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead><tbody>
   {report.groups.map(g=><tr key={g.version+':'+g.unit} className="border-t"><td className="p-2">{fmt.format(g.version)}</td><td className="p-2">{fmt.format(g.grossClaims)}</td><td className="p-2">{fmt.format(g.distinctReferrers)}</td><td className="p-2">{g.unit==='CREDIT_MINOR'?fmt.format(g.grossRewardMinor!/100)+' ج.م ترويجي':g.unit==='COINS'?fmt.format(g.grossCoins!)+' CUT Coins':fmt.format(g.voucherAllocations!)+' قسيمة'}</td></tr>)}
   </tbody></table></div>}
   <ReferralProgramReviewPanel key={programId+':'+report.monthKey} programId={programId} monthKey={report.monthKey}/>
  </>}
 </section>;
}
