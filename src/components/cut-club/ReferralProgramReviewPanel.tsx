'use client';
import {useEffect,useRef,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {parseReviewThresholds,parseReferralReviewResponse,type ReferralReviewReport} from '@/lib/referrals/programReviewContract';
const fmt=new Intl.NumberFormat('ar-EG-u-nu-latn');
// Operators enter a percentage, while the API retains exact basis points.
function percentToBasisPoints(value:string):string{
 const match=/^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value);
 if(!match)return '';
 const bps=Number(match[1])*100+Number((match[2]??'').padEnd(2,'0'));
 return bps>=1&&bps<=10000?String(bps):'';
}
export default function ReferralProgramReviewPanel({programId,monthKey}:{programId:string;monthKey:string}){
 const [values,setValues]=useState({minimumClaims:'',reversalPercent:'',dailyBurstClaims:''});
 const [report,setReport]=useState<ReferralReviewReport|null>(null);
 const [error,setError]=useState(''),[loading,setLoading]=useState(false);
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>pending.current?.abort(),[]);
 function edit(key:keyof typeof values,value:string){
  pending.current?.abort();setValues(v=>({...v,[key]:value}));setReport(null);setError('');setLoading(false);
 }
 let thresholds:ReturnType<typeof parseReviewThresholds>|null=null;
 try{thresholds=parseReviewThresholds({minimumClaims:values.minimumClaims,reversalRateBps:percentToBasisPoints(values.reversalPercent),dailyBurstClaims:values.dailyBurstClaims});}catch{/* require explicit valid limits */}
 async function load(){
  if(!thresholds)return;
  pending.current?.abort();const controller=new AbortController();pending.current=controller;
  setReport(null);setError('');setLoading(true);
  try{
   const q=new URLSearchParams({programId,month:monthKey,minimumClaims:String(thresholds.minimumClaims),reversalRateBps:String(thresholds.reversalRateBps),dailyBurstClaims:String(thresholds.dailyBurstClaims)});
   const response=await fetch('/api/admin/cut-club/referrals/programs/review?'+q,{cache:'no-store',credentials:'same-origin',signal:controller.signal});
   if(!response.ok)throw Error(response.status===503?'DISABLED':'UNAVAILABLE');
   const result=parseReferralReviewResponse(await response.json(),programId,monthKey,thresholds);
   if(!controller.signal.aborted)setReport(result);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error&&e.message==='DISABLED'?'المراجعة غير متاحة أو غير مفعلة حاليًا.':'تعذر تحميل نتائج مراجعة صالحة.');}
  finally{if(!controller.signal.aborted)setLoading(false);}
 }
 return <section aria-label="مراجعة نشاط الإحالات" className="space-y-3 rounded-lg border p-3">
  <h3 className="font-semibold">مراجعة نشاط الإحالات</h3>
  <p className="text-sm text-muted-foreground">مؤشرات للمراجعة اليدوية فقط، لا تثبت الاحتيال ولا توقف المكافآت. اختر حدود الفحص لهذه الفترة؛ اليوم محسوب بتوقيت UTC.</p>
  <form className="grid gap-2 sm:grid-cols-3" onSubmit={e=>{e.preventDefault();void load();}}>
   <label className="space-y-1"><span className="text-sm">أقل عدد إحالات لقياس الاسترجاع</span><Input type="number" min={2} max={100000} step={1} value={values.minimumClaims} onChange={e=>edit('minimumClaims',e.target.value)} required/></label>
   <label className="space-y-1"><span className="text-sm">حد نسبة الاسترجاع (%)</span><Input type="text" inputMode="decimal" maxLength={6} value={values.reversalPercent} onChange={e=>edit('reversalPercent',e.target.value)} required/></label>
   <label className="space-y-1"><span className="text-sm">حد الإحالات في يوم UTC واحد</span><Input type="number" min={2} max={100000} step={1} value={values.dailyBurstClaims} onChange={e=>edit('dailyBurstClaims',e.target.value)} required/></label>
   <Button type="submit" disabled={!thresholds||loading}>فحص الفترة</Button>
  </form>
  {loading&&<p role="status">جاري فحص النشاط…</p>}
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  {report&&<>
   <p>تمت مراجعة {fmt.format(report.reviewedReferrers)} من أصحاب الأكواد؛ {fmt.format(report.flagged.length)} تحتاج مراجعة وفق الحدود المختارة.</p>
   {report.flagged.length===0?<p>لا توجد مؤشرات وفق الحدود المختارة.</p>:<div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-right text-sm"><thead><tr>{['معرّف العميل','الإحالات','المسترجعة','أعلى عدد في يوم UTC','المؤشرات'].map(h=><th key={h} scope="col" className="p-2">{h}</th>)}</tr></thead><tbody>{report.flagged.map(r=><tr key={r.referrerId} className="border-t"><td className="p-2">{r.referrerId}</td><td className="p-2">{fmt.format(r.grossClaims)}</td><td className="p-2">{fmt.format(r.reversedClaims)} ({fmt.format(r.reversalRateBps/100)}%)</td><td className="p-2">{fmt.format(r.peakUtcDayClaims)}</td><td className="p-2">{r.signals.map(s=>s==='HIGH_REVERSAL_RATE'?'ارتفاع نسبة الاسترجاع':'تركيز الإحالات في يوم واحد').join('، ')}</td></tr>)}</tbody></table></div>}
  </>}
 </section>;
}
