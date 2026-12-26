'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Gift, Loader2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  fetchPosReferralPreview,
  normalizePosReferralCode,
  type PosReferralPreviewOutcome,
  type ReferralPreviewReason,
} from '@/lib/referrals/posReferralPreview';
import { REFERRAL_NEW_AFTER_MONTHS } from '@/lib/referrals/referralLapsed';
import PosReferrerFinder from './PosReferrerFinder';

import {parseDisposableDynamicCheckoutResponse,parseStagingVoucherPilotResponse,parseStagingCreditAwardPilotResponse,parseStagingCoinAwardPilotResponse,parseDynamicReferralReadPreview,type DynamicReferralReadPreview,type DynamicReferralFinancialQuote} from '@/lib/referrals/dynamicPosPreviewContract';

export const REASON_TEXT: Record<ReferralPreviewReason, string> = {
  SELF_REFERRAL: 'ده كود العميل نفسه. الكود لازم يكون بتاع صاحبه اللي جابه.',
  CODE_NOT_ACTIVE: 'الكود لسه مش شغال: صاحبه لازم يكون عمل زيارة مدفوعة الأول.',
  REFERRER_NOT_ELIGIBLE: 'صاحب الكود معندوش زيارة مدفوعة لسه، فالكود مش شغال.',
  REFERRED_ALREADY_VISITED: `العميل ده جه في آخر ${REFERRAL_NEW_AFTER_MONTHS} شهور. خصم الإحالة للعميل الجديد، أو اللي غايب ${REFERRAL_NEW_AFTER_MONTHS} شهور أو أكتر.`,
  ALREADY_CLAIMED: 'العميل ده استخدم كود إحالة قبل كده، والإحالة مرة واحدة بس.',
};

/** Accepts what a customer shows on the phone: with or without CUT-, small letters, spaces or dashes. */
export function cleanReferralInput(raw: string): string {
  const compact = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = compact.startsWith('CUT') ? compact.slice(3) : compact;
  return /^[0-9A-F]{24}$/.test(body) ? `CUT-${body}` : raw.trim().toUpperCase();
}

const money = (minor: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(minor / 100);
function awardText(q: DynamicReferralFinancialQuote) {
  if (q.unit === 'COINS') return `${q.awardUnits} كوين`;
  if (q.unit === 'CREDIT_MINOR') return `${money(q.awardUnits)} ج.م رصيد`;
  return `قسيمة خصم ${q.awardUnits / 100}%`;
}

type Problem = { title: string; detail: string };
const UNAVAILABLE: Problem = { title: 'مقدرناش نتأكد من الكود دلوقتي', detail: 'جرّب كمان شوية. مفيش أي خصم اتطبق.' };
function outcomeProblem(outcome: PosReferralPreviewOutcome): Problem | null {
  if (outcome.state === 'eligible') return null;
  if (outcome.state === 'ineligible') return { title: 'الكود مينفعش للعميل ده', detail: REASON_TEXT[outcome.reason] };
  if (outcome.state === 'not_found') return { title: 'الكود مش موجود', detail: 'راجع الكود حرف بحرف مع العميل، أو خليه يفتح صفحته في CUT CLUB ويوريك الكود.' };
  if (outcome.state === 'unauthorized') return { title: 'جلسة الكاشير انتهت', detail: 'سجّل دخول تاني وجرّب.' };
  return null;
}

/**
 * The referral code box on the invoice. Checking is read only; applying is an explicit cashier press
 * and the server rechecks the code and the fully paid invoice when the invoice is saved.
 * Parent keys by selected customer to prevent stale cross-customer code state.
 */
export default function PosReferralPreview({
  clientId, appliedCode = null, canApply = false, blockReason = null, onApply, onRemove, dynamic, suggestedCode = null, findReferrer = false,
}: {
  clientId: number;
  /** A code already on the customer's record (registered as coming with a friend's code). Filled in and checked by itself. */
  suggestedCode?: string | null;
  /** Show «مين صاحبه اللي جابه؟» so the cashier can pick the friend by phone or name instead of typing a code. */
  findReferrer?: boolean;
  appliedCode?: string | null;
  canApply?: boolean;
  blockReason?: string | null;
  onApply?: (code: string, clientId: number) => void;
  onRemove?: () => void;
  dynamic?:{readOnly?:boolean;stagingPilot?:boolean;key:string;items:{proId:number;sPrice:number;qty:number;bonus:number}[];onApply:(code:string,clientId:number,quote:DynamicReferralFinancialQuote)=>void};
}) {
  const suggested = suggestedCode ? normalizePosReferralCode(cleanReferralInput(suggestedCode)) : null;
  const [code, setCode] = useState(appliedCode ?? suggested ?? '');
  const [referrerName, setReferrerName] = useState<string | null>(null);
  // Set when the cashier picks the friend from the search: that tap is the apply, so nothing more to press.
  const [applyOnPick, setApplyOnPick] = useState<string | null>(null);
  const [fromRecord, setFromRecord] = useState(!appliedCode && !!suggested);
  const [showCodeBox, setShowCodeBox] = useState(!findReferrer || !!appliedCode || !!suggested);
  const [checking, setChecking] = useState(false);
  const [outcome, setOutcome] = useState<PosReferralPreviewOutcome | null>(null);
  const [dynamicQuote,setDynamicQuote]=useState<DynamicReferralFinancialQuote|null>(null);
  const [readPreview,setReadPreview]=useState<DynamicReferralReadPreview|null>(null);
  const [problem,setProblem]=useState<Problem|null>(null);
  const [validationError, setValidationError] = useState('');
  const sequenceRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const autoCheckedRef = useRef('');
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => () => {
    sequenceRef.current += 1;
    abortRef.current?.abort();
  }, []);

  const reset = () => { setOutcome(null); setDynamicQuote(null); setReadPreview(null); setProblem(null); setValidationError(''); };

  const handleCodeChange = (value: string) => {
    if (appliedCode) onRemove?.();
    sequenceRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setChecking(false);
    if (!normalizePosReferralCode(cleanReferralInput(value))) autoCheckedRef.current = '';
    setCode(value);
    setReferrerName(null);
    setFromRecord(false);
    setApplyOnPick(null);
    reset();
  };
  const pickReferrer = (picked: string, name: string) => {
    handleCodeChange(picked);
    setReferrerName(name);
    setApplyOnPick(picked);
    setShowCodeBox(true);
  };

  // A full code (typed or pasted) checks itself once; the button stays for a re-check.
  useEffect(() => {
    const normalized = normalizePosReferralCode(cleanReferralInput(code));
    if (!normalized || autoCheckedRef.current === normalized || checking) return;
    if (dynamic && dynamic.items.length === 0) return;
    autoCheckedRef.current = normalized;
    formRef.current?.requestSubmit();
  }, [code, checking, dynamic]);

  /** When the campaign says no, ask the plain rule check why, so the cashier can tell the customer. */
  async function explainRefusal(normalized: string, signal: AbortSignal): Promise<Problem> {
    const generic = { title: 'الكود مينفعش على الفاتورة دي', detail: 'راجع الكود مع العميل. لو الكود صح، يبقى العميل أو صاحب الكود مش مستوفي شروط الإحالة.' };
    try {
      const result = await fetchPosReferralPreview(clientId, normalized, signal);
      return outcomeProblem(result) ?? generic;
    } catch { return generic; }
  }

  async function handleCheck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sequenceRef.current += 1;
    abortRef.current?.abort();
    const sequence = sequenceRef.current;
    const cleaned = cleanReferralInput(code);
    if (cleaned !== code) setCode(cleaned);
    const normalized = normalizePosReferralCode(cleaned);
    reset();
    if (!normalized) {
      setChecking(false);
      setValidationError('اكتب الكود كامل: CUT- وبعدها 24 حرف أو رقم. ينفع تلصقه زي ما هو.');
      return;
    }
    autoCheckedRef.current = normalized;

    const controller = new AbortController();
    abortRef.current = controller;
    setChecking(true);
    try {
      if(dynamic){
        const response=await fetch('/api/pos/referrals/dynamic-preview',{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,
          headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId,code:normalized,items:dynamic.items})});
        const data=await response.json().catch(()=>null);
        if(sequence!==sequenceRef.current||controller.signal.aborted)return;
        if(dynamic.readOnly){
          const preview=response.ok?parseDynamicReferralReadPreview(data):null;
          setReadPreview(preview);
          if(!preview){const why=await explainRefusal(normalized,controller.signal);if(sequence===sequenceRef.current)setProblem(why);}
          return;
        }
        const quote=response.ok?(dynamic.stagingPilot?(parseStagingVoucherPilotResponse(data)??parseStagingCreditAwardPilotResponse(data)??parseStagingCoinAwardPilotResponse(data)):parseDisposableDynamicCheckoutResponse(data)):null;
        if(quote){setDynamicQuote(quote);return;}
        const kind=data&&typeof data==='object'?(data as {kind?:unknown}).kind:null;
        const why=kind==='NO_MATCH'
          ?{title:'مفيش عرض إحالة على الخدمات دي',detail:'عرض الإحالة شغال على خدمات وفروع معينة بس. جرّب بعد ما تضيف الخدمة الأساسية.'}
          :kind==='BLOCKED'
            ?{title:'صاحب الكود وصل للحد المسموح',detail:'عرض الإحالة وصل لحده الشهر ده لصاحب الكود أو للبرنامج. العميل يقدر يدفع عادي من غير الخصم.'}
            :response.status>=500?UNAVAILABLE
            :await explainRefusal(normalized,controller.signal);
        if(sequence===sequenceRef.current&&!controller.signal.aborted)setProblem(why);
        return;
      }
      const result = await fetchPosReferralPreview(clientId, normalized, controller.signal);
      if (sequence === sequenceRef.current && !controller.signal.aborted) {
        setOutcome(result);
        setProblem(outcomeProblem(result) ?? (result.state === 'eligible' ? null : UNAVAILABLE));
      }
    } catch {
      if (sequence === sequenceRef.current && !controller.signal.aborted) {
        setOutcome({ state: 'error' });
        setProblem(UNAVAILABLE);
      }
    } finally {
      if (sequence === sequenceRef.current) {
        abortRef.current = null;
        setChecking(false);
      }
    }
  }

  const fixedEligible = outcome?.state === 'eligible';
  const canShowApply = ((dynamic && !dynamic.readOnly && !!dynamicQuote) || (!!onApply && fixedEligible)) && !appliedCode;
  const applyNow = () => {
    const normalized = normalizePosReferralCode(cleanReferralInput(code));
    if (!normalized || !canApply || checking) return;
    if (dynamic && dynamicQuote) dynamic.onApply(normalized, clientId, dynamicQuote);
    else if (onApply) onApply(normalized, clientId);
  };
  useEffect(() => {
    if (!applyOnPick || !canShowApply || !canApply || checking) return;
    if (normalizePosReferralCode(cleanReferralInput(code)) !== applyOnPick) return;
    setApplyOnPick(null);
    applyNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyOnPick, canShowApply, canApply, checking, code]);

  return (
    <section
      className="rounded-xl border-2 border-success/40 bg-success-soft/40 p-3 space-y-3"
      dir="rtl"
      aria-label="كود الإحالة"
      data-testid="pos-referral-preview"
    >
      <div className="flex items-start gap-2">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-success text-success-foreground"><Gift className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0">
          <h3 className="text-base font-bold">{findReferrer ? "إحالة من صاحب" : "كود إحالة"}</h3>
          <p className="text-xs leading-5 text-muted-foreground">{findReferrer ? 'العميل جاي من طرف صاحبه؟ دوّر على صاحبه برقمه أو اسمه واضغط عليه، والعميل ياخد خصم الزيارة الأولى.' : 'العميل جاي من طرف صاحبه؟ اكتب أو الصق كود صاحبه، وهياخد خصم الزيارة الأولى.'}</p>
        </div>
      </div>
      {blockReason && !appliedCode ? (
        <p data-testid="referral-block-reason" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-2 py-1.5 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{blockReason}
        </p>
      ) : null}
      {fromRecord && code ? (
        <p data-testid="referral-from-record" className="rounded-lg border border-success/40 bg-background px-2 py-1.5 text-xs font-semibold text-success">
          العميل متسجّل إنه جاي بكود صاحبه، فالكود اتكتب لوحده.
        </p>
      ) : null}
      {findReferrer && !appliedCode && !fromRecord ? (
        <PosReferrerFinder clientId={clientId} disabled={checking} onPick={pickReferrer} />
      ) : null}
      {referrerName ? <p data-testid="referral-referrer-name" className="text-xs font-semibold">صاحبه: {referrerName}</p> : null}
      {!showCodeBox ? (
        <button type="button" data-testid="referral-show-code" className="text-xs font-semibold text-muted-foreground underline" onClick={() => setShowCodeBox(true)}>
          معاه الكود نفسه؟ اكتبه أو الصقه
        </button>
      ) : null}
      <form ref={formRef} onSubmit={handleCheck} className={showCodeBox ? 'flex gap-2' : 'hidden'}>
        <Input
          aria-label="كود الإحالة"
          data-testid="referral-code-input"
          dir="ltr"
          autoComplete="off"
          inputMode="text"
          value={code}
          onChange={(event) => handleCodeChange(event.target.value)}
          onPaste={(event) => { const text = event.clipboardData.getData('text'); if (text) { event.preventDefault(); handleCodeChange(cleanReferralInput(text)); } }}
          placeholder="CUT-…"
          className="h-12 min-w-0 flex-1 bg-background text-base font-semibold tracking-wide"
          maxLength={60}
        />
        <Button
          type="submit"
          className="h-12 shrink-0 px-4"
          disabled={checking || !code.trim() || (!!dynamic && dynamic.items.length === 0)}
          data-testid="referral-check-button"
        >
          {checking ? <Loader2 className="h-4 w-4 animate-spin" aria-label="جاري التأكد" /> : 'تأكد'}
        </Button>
      </form>
      {validationError ? <p role="alert" className="text-xs text-destructive">{validationError}</p> : null}

      {problem ? (
        <div role="alert" data-testid="referral-preview-result" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive-soft px-3 py-2 text-destructive">
          <XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div><p className="text-sm font-bold">{problem.title}</p><p className="text-xs leading-5">{problem.detail}</p></div>
        </div>
      ) : null}

      {fixedEligible && !appliedCode ? (
        <div role="status" data-testid="referral-preview-result" className="rounded-lg border border-success/50 bg-background px-3 py-2">
          <p className="flex items-center gap-2 text-sm font-bold text-success"><CheckCircle2 className="h-5 w-5" aria-hidden="true" />الكود صالح، والعميل يستاهل خصم 50%</p>
          <p className="text-xs text-muted-foreground">الخصم مش مطبّق لسه. دوس الزرار تحت.</p>
        </div>
      ) : null}

      {dynamic?.readOnly&&readPreview&&<p role="status" data-testid="dynamic-referral-read-result" className="text-sm">خصم الإحالة {readPreview.friendDiscountBps/100}% — العميل هيدفع {money(readPreview.payableMinor)} ج.م. ده عرض للمعاينة بس ومش بيتطبق دلوقتي.</p>}

      {dynamic&&!dynamic.readOnly&&dynamicQuote&&<div role="status" className="space-y-1 rounded-lg border border-success/50 bg-background px-3 py-2" data-testid="dynamic-referral-result">
        <p className="flex items-center gap-2 text-sm font-bold text-success"><CheckCircle2 className="h-5 w-5" aria-hidden="true" />الكود صالح</p>
        <p className="text-sm">العميل ياخد خصم <strong>{dynamicQuote.friendDiscountBps/100}%</strong> وهيدفع <strong className="tabular-nums">{money(dynamicQuote.grandTotalMinor)} ج.م</strong></p>
        <p className="text-xs text-muted-foreground">صاحب الكود هياخد {awardText(dynamicQuote)} أول ما الفاتورة تتدفع.</p>
      </div>}

      {canShowApply ? (
        <div className="space-y-1">
          <Button
            type="button"
            data-testid={dynamic?'dynamic-referral-apply':'referral-apply-button'}
            className="h-12 w-full bg-success text-base font-bold text-success-foreground hover:bg-success/90"
            disabled={!canApply || checking}
            onClick={applyNow}
          >
            طبّق خصم الإحالة {dynamicQuote ? dynamicQuote.friendDiscountBps/100 : 50}%
          </Button>
          {!canApply && (
            <p role="alert" className="text-xs text-destructive">
              {blockReason ?? 'شيل أي خصم يدوي أو قسيمة من الفاتورة، وخليها خدمات بس، وبعدين طبّق الإحالة.'}
            </p>
          )}
        </div>
      ) : null}

      {appliedCode && onRemove ? (
        <div className="space-y-1">
          <p role="status" className="text-sm font-semibold text-success">خصم الإحالة متطبّق، وهيتأكد تاني وقت الحفظ.</p>
          <Button type="button" variant="outline" data-testid="referral-remove-button" className="w-full"
            onClick={() => { onRemove(); reset(); setCode(''); autoCheckedRef.current = ''; }}>
            إلغاء خصم الإحالة
          </Button>
        </div>
      ) : null}
      <p className="text-[11px] text-muted-foreground" data-testid="referral-preview-disclaimer">
        {findReferrer
          ? 'التأكد من الكود مش بيطبّق خصم لوحده. لو اخترت صاحبه من البحث والكود صالح، الخصم بيتطبّق على طول؛ لو كتبت الكود، دوس «طبّق». مكافأة صاحبه بتنزل بعد الدفع.'
          : 'التأكد من الكود مش بيطبّق خصم. الخصم بيتطبّق لما تدوس «طبّق»، ومكافأة صاحب الكود بتنزل بعد الدفع.'}
      </p>
    </section>
  );
}
