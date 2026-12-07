'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  assertReferralProgram, monthlyTierEntitlement, permanentReferralPreset, referralMonthKey,
  simulateReferralReward, type ReferralProgramVersion, type ReferralEvaluationFacts, type RewardUnit,
} from '@/lib/referrals/programRules';

type TierDraft = { count: string; total: string };
type Draft = {
  priority: string; start: string; end: string; zone: string; enabled: boolean;
  audience: ReferralProgramVersion['inviteeAudience']; inactiveDays: string;
  referrerSegments: string; inviteeSegments: string; branches: string; services: string;
  minimum: string; discount: string; unit: RewardUnit; kind: 'PER_REFERRAL' | 'MONTHLY_TIERS';
  amount: string; tiers: TierDraft[];
};
type Scenario = {
  date: string; branch: string; services: string; referrerSegments: string; inviteeSegments: string;
  invoice: string; count: string; visited: boolean; inactiveDays: string;
  paid: boolean; active: boolean; claimed: boolean; self: boolean;
};
const initialDraft = (): Draft => ({
  priority:'100', start:'', end:'', zone:'Africa/Cairo', enabled:true, audience:'NEW',
  inactiveDays:'90', referrerSegments:'', inviteeSegments:'', branches:'', services:'',
  minimum:'0', discount:'50', unit:'CREDIT_MINOR', kind:'MONTHLY_TIERS', amount:'20',
  tiers:[{count:'1',total:'20'},{count:'2',total:'45'},{count:'3',total:'75'}],
});
const initialScenario = (): Scenario => ({
  date:'2026-12-15T10:00', branch:'1', services:'7', referrerSegments:'', inviteeSegments:'',
  invoice:'400', count:'0', visited:false, inactiveDays:'90', paid:true, active:true, claimed:false, self:false,
});
const selectClass = 'h-11 w-full rounded-lg border border-input bg-background px-2 text-sm';
function Field({label,children}:{label:string;children:ReactNode}) {
  return <label className="grid gap-1 text-sm"><span>{label}</span>{children}</label>;
}
function Toggle({label,value,onChange}:{label:string;value:boolean;onChange:(v:boolean)=>void}) {
  return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value} onChange={e=>onChange(e.target.checked)}/>{label}</label>;
}
function integer(text:string) {
  if(!/^\d+$/.test(text)) throw Error('أدخل عددًا صحيحًا صالحًا.');
  const n=Number(text);
  if(!Number.isSafeInteger(n)) throw Error('القيمة أكبر من الحد المسموح.');
  return n;
}
function minor(text:string) {
  if(!/^\d+(?:\.\d{1,2})?$/.test(text)) throw Error('أدخل مبلغًا أو نسبة بحد أقصى منزلتين عشريتين.');
  const [whole,fraction='']=text.split('.');
  const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(n)) throw Error('القيمة أكبر من الحد المسموح.');
  return n;
}
const keys=(text:string)=>text.trim()?text.split(',').map(s=>s.trim()):[];
const ids=(text:string)=>keys(text).map(integer);
function utc(text:string):string|null {
  if(!text) return null;
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text)) throw Error('أدخل تاريخًا ووقتًا صالحين.');
  return text+':00Z';
}
function quantity(unit:RewardUnit,text:string) {
  return unit==='COINS'?integer(text):minor(text);
}
function format(unit:RewardUnit,value:number) {
  return unit==='COINS'?value+' نقطة':(value/100).toLocaleString('en-US',{maximumFractionDigits:2})+(unit==='VOUCHER_BPS'?'% قسيمة':' جنيه رصيد');
}
function build(d:Draft):ReferralProgramVersion {
  const reward = d.kind==='MONTHLY_TIERS'
    ? {kind:'MONTHLY_TIERS' as const,unit:d.unit==='COINS'?'COINS' as const:'CREDIT_MINOR' as const,tiers:d.tiers.map(t=>({count:integer(t.count),total:quantity(d.unit,t.total)}))}
    : {kind:'PER_REFERRAL' as const,unit:d.unit,amount:quantity(d.unit,d.amount)};
  if(d.kind==='MONTHLY_TIERS'&&d.unit==='VOUCHER_BPS') throw Error('القسيمة النسبية متاحة لكل إحالة فقط.');
  const program:ReferralProgramVersion={
    ...permanentReferralPreset('simulation'),programId:'draft',enabled:d.enabled,
    priority:integer(d.priority),startsAtUtc:utc(d.start),endsAtUtc:utc(d.end),timeZone:d.zone,
    inviteeAudience:d.audience,inactiveDays:integer(d.inactiveDays),referrerSegments:keys(d.referrerSegments),
    inviteeSegments:keys(d.inviteeSegments),branchIds:ids(d.branches),serviceIds:ids(d.services),
    minimumInvoiceMinor:minor(d.minimum),friendDiscountBps:minor(d.discount),reward,
  };
  assertReferralProgram(program);
  return program;
}
function calculate(d:Draft,s:Scenario) {
  const program=build(d);
  const occurredAtUtc=utc(s.date);
  if(!occurredAtUtc) throw Error('حدد وقت العملية التجريبية.');
  const facts:ReferralEvaluationFacts={
    tenantId:'simulation',occurredAtUtc,referrerId:1,inviteeId:s.self?1:2,
    referrerHasPaidVisit:s.paid,inviteeHasPaidVisit:s.visited,
    inviteeDaysSinceLastPaidVisit:s.visited?integer(s.inactiveDays):null,codeActive:s.active,alreadyClaimed:s.claimed,
    branchId:integer(s.branch),serviceIds:ids(s.services),referrerSegments:keys(s.referrerSegments),
    inviteeSegments:keys(s.inviteeSegments),invoiceMinor:minor(s.invoice),
  };
  const period=referralMonthKey(facts.occurredAtUtc,program.timeZone);
  const count=integer(s.count);
  const prior=program.reward.kind==='MONTHLY_TIERS'?monthlyTierEntitlement(program.reward,count):0;
  const outcome=simulateReferralReward(program,facts,{
    tenantId:facts.tenantId,referrerId:1,programId:program.programId,version:program.version,
    monthKey:period,qualifyingCount:count,alreadyAwarded:prior,
  });
  return {outcome,period,discount:program.friendDiscountBps,prior};
}

/** All state is ephemeral, synthetic, and local. No fetch, persistence, or publication. */
export default function ReferralProgramBuilder(){
  const [draft,setDraft]=useState<Draft>(initialDraft);
  const [scenario,setScenario]=useState<Scenario>(initialScenario);
  const [result,setResult]=useState<ReturnType<typeof calculate>|null>(null);
  const [error,setError]=useState('');
  function change<K extends keyof Draft>(key:K,value:Draft[K]){setDraft(d=>({...d,[key]:value}));setResult(null);setError('');}
  function fact<K extends keyof Scenario>(key:K,value:Scenario[K]){setScenario(s=>({...s,[key]:value}));setResult(null);setError('');}
  function preset(monthly:boolean){
    setDraft(monthly?initialDraft():{...initialDraft(),kind:'PER_REFERRAL',unit:'VOUCHER_BPS',priority:'0'});
    setResult(null);setError('');
  }
  function run(){
    try{setResult(calculate(draft,scenario));setError('');}
    catch(e){setResult(null);setError(e instanceof Error&&/^[\u0600-\u06FF]/.test(e.message)?e.message:'راجع الفترة والنسب والشرائح والمستويات والقيم المدخلة. يجب أن تزيد المستويات والمكافآت بالترتيب.');}
  }
  const text=(label:string,key:Extract<keyof Draft,string>,type='text')=>
    <Field label={label}><Input type={type} value={String(draft[key])} onChange={e=>change(key,e.target.value as never)}/></Field>;
  const simText=(label:string,key:Extract<keyof Scenario,string>,type='text')=>
    <Field label={label}><Input type={type} value={String(scenario[key])} onChange={e=>fact(key,e.target.value as never)}/></Field>;
  return <section dir="rtl" className="space-y-5" aria-label="مصمم برامج الإحالات">
    <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
      <h2 className="text-lg font-bold">مصمم برامج الإحالات</h2>
      <p className="mt-1 text-sm">محاكاة فقط — لا تحفظ القواعد ولا تنشرها ولا تصرف مكافآت. الأرقام ومعرّفات الفروع والخدمات هنا افتراضية.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={()=>preset(false)}>قالب 50% / 20%</Button>
        <Button type="button" variant="outline" onClick={()=>preset(true)}>تحدي شهري 20 / 45 / 75</Button>
      </div>
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="space-y-4 rounded-xl border p-4">
        <h3 className="font-semibold">1. قواعد البرنامج</h3>
        <Toggle label="البرنامج نشط في المحاكاة" value={draft.enabled} onChange={v=>change('enabled',v)}/>
        <div className="grid gap-3 sm:grid-cols-2">
          {text('أولوية البرنامج','priority','number')}
          {text('المنطقة الزمنية','zone')}
          {text('بداية البرنامج (UTC)','start','datetime-local')}
          {text('نهاية البرنامج (UTC) — غير شاملة','end','datetime-local')}
          <Field label="شريحة العميل المدعو"><select className={selectClass} value={draft.audience} onChange={e=>change('audience',e.target.value as Draft['audience'])}><option value="NEW">جديد فقط</option><option value="INACTIVE">غير نشط</option><option value="ALL">الجميع</option></select></Field>
          {draft.audience==='INACTIVE'&&text('أيام عدم النشاط','inactiveDays','number')}
          {text('شرائح صاحب الكود (بفواصل)','referrerSegments')}
          {text('شرائح المدعو (بفواصل)','inviteeSegments')}
          {text('معرّفات الفروع (بفواصل)','branches')}
          {text('معرّفات الخدمات (بفواصل)','services')}
          {text('الحد الأدنى للفاتورة (جنيه)','minimum','number')}
          {text('خصم المدعو (%)','discount','number')}
        </div>
        <p className="text-xs text-muted-foreground">اترك قوائم الشرائح والفروع والخدمات فارغة لعدم التقييد. التوقيت المدخل UTC، والشهر يحسب حسب المنطقة الزمنية.</p>
        <h3 className="font-semibold">2. المكافأة والمستويات</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="طريقة المكافأة"><select className={selectClass} value={draft.kind} onChange={e=>{
            const kind=e.target.value as Draft['kind'];
            setDraft(d=>({...d,kind,unit:kind==='MONTHLY_TIERS'&&d.unit==='VOUCHER_BPS'?'CREDIT_MINOR':d.unit}));setResult(null);setError('');
          }}><option value="PER_REFERRAL">لكل إحالة</option><option value="MONTHLY_TIERS">تراكمي خلال الشهر</option></select></Field>
          <Field label="نوع المكافأة"><select className={selectClass} value={draft.unit} onChange={e=>change('unit',e.target.value as RewardUnit)}>
            <option value="CREDIT_MINOR">رصيد بالجنيه</option><option value="COINS">نقاط</option>{draft.kind==='PER_REFERRAL'&&<option value="VOUCHER_BPS">قسيمة خصم %</option>}
          </select></Field>
        </div>
        {draft.kind==='PER_REFERRAL'?text('قيمة المكافأة','amount','number'):<>
          {draft.tiers.map((tier,i)=><div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field label={'عدد الإحالات للمستوى '+(i+1)}><Input type="number" min={1} value={tier.count} onChange={e=>change('tiers',draft.tiers.map((t,j)=>j===i?{...t,count:e.target.value}:t))}/></Field>
            <Field label={'إجمالي المكافأة للمستوى '+(i+1)}><Input type="number" min={0} value={tier.total} onChange={e=>change('tiers',draft.tiers.map((t,j)=>j===i?{...t,total:e.target.value}:t))}/></Field>
            <Button type="button" variant="outline" disabled={draft.tiers.length===1} aria-label={'حذف المستوى '+(i+1)} onClick={()=>change('tiers',draft.tiers.filter((_,j)=>i!==j))}>حذف</Button>
          </div>)}
          <Button type="button" variant="outline" disabled={draft.tiers.length>=100} onClick={()=>change('tiers',[...draft.tiers,{count:'',total:''}])}>إضافة مستوى</Button>
          <p className="text-xs text-muted-foreground">الإجمالي تراكمي؛ 20 ثم 45 يعني صرف فرق 25 فقط، وليس 45 مرة أخرى.</p>
        </>}
      </div>
      <div className="space-y-4 rounded-xl border p-4">
        <h3 className="font-semibold">3. حالة تجريبية</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {simText('وقت العملية التجريبية (UTC)','date','datetime-local')}
          {simText('فرع العملية','branch','number')}
          {simText('خدمات العملية (بفواصل)','services')}
          {simText('شرائح صاحب الكود التجريبية','referrerSegments')}
          {simText('شرائح المدعو التجريبية','inviteeSegments')}
          {simText('قيمة الفاتورة (جنيه)','invoice','number')}
          {draft.kind==='MONTHLY_TIERS'&&simText('الإحالات السابقة في نفس الشهر','count','number')}
          {scenario.visited&&simText('أيام منذ آخر زيارة مدفوعة','inactiveDays','number')}
        </div>
        <Toggle label="صاحب الكود لديه زيارة مدفوعة" value={scenario.paid} onChange={v=>fact('paid',v)}/>
        <Toggle label="المدعو لديه زيارة سابقة" value={scenario.visited} onChange={v=>fact('visited',v)}/>
        <Toggle label="الكود نشط" value={scenario.active} onChange={v=>fact('active',v)}/>
        <Toggle label="سبق للمدعو استخدام إحالة" value={scenario.claimed} onChange={v=>fact('claimed',v)}/>
        <Toggle label="إحالة ذاتية" value={scenario.self} onChange={v=>fact('self',v)}/>
        <Button type="button" className="w-full" onClick={run}>حساب المحاكاة</Button>
        {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
        {result&&<div role="status" className="space-y-2 rounded-lg border p-3" data-testid="referral-simulation-result">
          <p className="text-sm text-muted-foreground">شهر المحاسبة: {result.period}</p>
          {result.outcome?<><p className="font-semibold">مؤهل في المحاكاة</p>
            <p>خصم المدعو: {result.discount/100}%</p>
            <p>المكافأة الإضافية: <strong>{format(result.outcome.unit,result.outcome.additionalAward)}</strong></p>
            {result.outcome.cumulativeEntitlement!==null&&<p>الإجمالي التراكمي: <strong>{format(result.outcome.unit,result.outcome.cumulativeEntitlement)}</strong></p>}
          </>:<p>غير مؤهل وفق القواعد المدخلة.</p>}
          <p className="text-xs text-muted-foreground">ليست مكافأة مستحقة أو رصيدًا حقيقيًا.</p>
        </div>}
      </div>
    </div>
  </section>;
}
