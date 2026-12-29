'use client';

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useCutClubVoucherPreview } from '@/hooks/useCutClubVoucherPreview';
import {acquirePendingSaleRequestId,clearPendingSaleRequestId,hasUnresolvedSaleRequest} from '@/lib/sales/clientSaleRequestId';
const POS_SALE_IDEMPOTENCY_UI_ENABLED=process.env.NEXT_PUBLIC_POS_SALE_IDEMPOTENCY_ENABLED==='true';
import {referralDraftStale,referralDraftPayload,createVoucherDraft,createCreditDraft,createCampaignDraft,type PosReferralDraft} from '@/lib/referrals/posReferralDraft';
import type {UnifiedPosVoucher} from '@/lib/referrals/posUnifiedWallet';
import type {DynamicReferralFinancialQuote} from '@/lib/referrals/dynamicPosPreviewContract';
const STAGING_VOUCHER_PILOT_UI_ENABLED=process.env.NEXT_PUBLIC_REFERRAL_STAGING_VOUCHER_PILOT==='true';
const DYNAMIC_REFERRAL_UI_ENABLED=process.env.NEXT_PUBLIC_REFERRAL_DISPOSABLE_DYNAMIC_CHECKOUT==='true'&&!STAGING_VOUCHER_PILOT_UI_ENABLED;
const DYNAMIC_REFERRAL_READ_UI_ENABLED=process.env.NEXT_PUBLIC_REFERRAL_DYNAMIC_POS_PREVIEW_ENABLED==='true'&&!DYNAMIC_REFERRAL_UI_ENABLED&&!STAGING_VOUCHER_PILOT_UI_ENABLED;
const POS_REFERRALS_UI_ENABLED=POS_SALE_IDEMPOTENCY_UI_ENABLED&&process.env.NEXT_PUBLIC_POS_REFERRAL_CHECKOUT_ENABLED==='true';
import { AlertTriangle, CheckCircle, X } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import RecentInvoicesDrawer from '@/components/pos/RecentInvoicesDrawer';
import CashierAssistantPanel from '@/components/pos/CashierAssistantPanel';
import { invalidateRecentInvoicesCache } from '@/lib/recentInvoicesCache';
import QuickActionsBar, { type QuickActionId } from '@/components/pos/QuickActionsBar';
import PaymentTransferModal from '@/components/pos/PaymentTransferModal';
import QuickExpenseModal from '@/components/pos/QuickExpenseModal';
import QuickIncomeModal from '@/components/pos/QuickIncomeModal';
import QuickWhatsAppModal from '@/components/pos/QuickWhatsAppModal';
import TipsModal from '@/components/pos/TipsModal';
import CustomerSearch from '@/components/pos/CustomerSearch';
import CustomerHistoryPanel, { type LastSaleAutoFill } from '@/components/pos/CustomerHistoryPanel';
import QuickCustomerModal from '@/components/pos/QuickCustomerModal';
import CompleteCustomerModal from '@/components/pos/CompleteCustomerModal';
import BarberCarousel from '@/components/pos/luxury/BarberCarousel';
import ServiceCatalog from '@/components/pos/luxury/ServiceCatalog';
import PackagesSection from '@/components/pos/luxury/PackagesSection';
import ProductCatalog, { type CatalogProduct } from '@/components/pos/luxury/ProductCatalog';
import ProductSellerSelect,{isKnownRetailOnly,productSellerOptions} from '@/components/pos/ProductSellerSelect';
import type {ProductTargetReleaseState} from '@/lib/sales/productTargetReleasePolicy';
import { cn } from '@/lib/utils';
import { fetchWithTimeout } from '@/lib/fetchWithTimeout';
import { useHistoryEntryState } from '@/lib/useHistoryEntryState';
import PosInvoicePanel, { PosInvoiceSaveActions } from '@/components/pos/PosInvoicePanel';
import MobilePosHeader from '@/components/pos/mobile/MobilePosHeader';
import MobileInvoiceBar from '@/components/pos/mobile/MobileInvoiceBar';
import MobileInvoiceSheet from '@/components/pos/mobile/MobileInvoiceSheet';
import PrintInvoiceModal from '@/components/pos/PrintInvoiceModal';
import VisitProductsPanel from '@/components/pos/VisitProductsPanel';
import ClientVouchersModal from '@/components/pos/ClientVouchersModal';
import type { PosSchoolApplied } from '@/components/pos/PosSchoolDiscount';
import CutPassPanel from '@/components/pos/CutPassPanel';
import StoreOrdersPanel, { type PosStoreOrder } from '@/components/pos/StoreOrdersPanel';
import { findLineForPassUnit, keepValidChosen, type ChosenPassUnit } from '@/lib/cut-pass/posLines';
import { computeServiceLineTotals } from '@/lib/sales/service-line-totals';
import { applyHeldVouchersToLines, type UsedHeldVoucher } from '@/lib/pricing/posHandoffVouchers';
import { applyBookingOffersToLines, giftLineTotals, type PosBookingOffer } from '@/lib/pricing/posBookingOffers';
import DayRolloverModal from '@/components/session/DayRolloverModal';
import CloseDayModal from '@/components/session/CloseDayModal';
import { useShiftOperationalGate } from '@/components/session/ShiftOperationalGateProvider';
import TeamAttendanceWidget from '@/components/pos/TeamAttendanceWidget';
import BarberHandoffInbox from '@/components/pos/BarberHandoffInbox';
import { BookingQueueButton, BookingQueueSheet, useBookingQueue } from '@/components/pos/BookingQueueInbox';
import AddonTransferInbox from '@/components/pos/AddonTransferInbox';
import { useTeamAttendance } from '@/hooks/useTeamAttendance';
import { useSaleState } from '@/hooks/useSaleState';
import { useSession } from '@/hooks/useSession';
import { useDayRollover } from '@/hooks/useDayRollover';
import { printReceiptWithFallback, type PrintReceiptData } from '@/lib/printService';
import { isCustomerIncomplete } from '@/lib/customerSource';
import type { Barber, Service, PaymentMethod, Customer, CartItem } from '@/lib/types';
import {decemberErrorMessage,decemberGroupSwitchBlock,type DecemberGroupContext,type DecemberGroupTarget} from '@/lib/campaigns/december-exam/posUx';
import type {DecemberOffer} from '@/components/pos/DecemberReception';
import { isGroomHomeVisitCategory } from '@/lib/catalog/groomOptionalAddons';

// ─── Toast Types ─────────────────────────────────────────────────────────
interface Toast { id: number; type: 'success' | 'error' | 'info'; message: string }

// ─── Toast Component ─────────────────────────────────────────────────────────
function ToastList({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="fixed bottom-4 end-4 z-50 flex w-80 max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))] flex-col gap-2" dir="rtl" role="status" aria-live="polite">
      {toasts.map(t => (
        <div
          key={t.id}
          className={`flex items-center gap-3 rounded-xl border border-border border-s-4 bg-card px-4 py-3 text-sm font-medium shadow-lg transition-all
            ${t.type === 'success' ? 'border-s-success text-success' : ''}
            ${t.type === 'error' ? 'border-s-destructive text-destructive' : ''}
            ${t.type === 'info' ? 'border-s-info text-foreground' : ''}
          `}
        >
          {t.type === 'success' && <CheckCircle className="w-4 h-4 shrink-0" />}
          {t.type === 'error' && <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span className="flex-1">{t.message}</span>
          <button onClick={() => dismiss(t.id)} className="opacity-60 hover:opacity-100"><X className="w-3.5 h-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

export default function PosPage() {
  // ───────────────── Toast System ─────────────────
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);

  const addToast = useCallback((type: Toast['type'], message: string) => {
    const id = ++toastIdRef.current;
    setToasts(p => [...p, { id, type, message }]);
    setTimeout(() => setToasts(p => p.filter(t => t.id !== id)), 3000);
  }, []);

  const dismissToast = useCallback((id: number) => setToasts(p => p.filter(t => t.id !== id)), []);

  // ───────────────── Session ─────────────────
  const { shift, viewBranch, revision, loading: sessionLoading, refresh: refreshSession } = useSession();
  const { ensureShiftWrite } = useShiftOperationalGate();

  // Set page title
  useEffect(() => {
    document.title = 'نقطة البيع | نظام نقاط البيع';
  }, []);

  // ───────────────── Day rollover detection ─────────────────
  const rollover = useDayRollover();

  // ───────────────── Close day modal ─────────────────
  const [closeDayOpen, setCloseDayOpen] = useState(false);

  // ───────────────── Lookup data ─────────────────
  const [barbers, setBarbers] = useState<Barber[]>([]);
  const [otherEmployees, setOtherEmployees] = useState<Barber[]>([]);
  const [otherEmployeesLoading, setOtherEmployeesLoading] = useState(true);
  const [services, setServices] = useState<Service[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const catalogBranchRef = useRef<number | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);

  // ───────────────── Sale state ─────────────────
  const {
    state:baseState, totals:baseTotals,
    setCustomer: setCustomerBase, setBarber, addItem, addItems, removeItem, removeItems, updateItem,
    setDiscountPercent, setDiscountValue,
    applyDiscountToLargestLine,
    applyFreeServiceLine,
    applyServiceDiscountLine,
    setPaymentMethod,
    setPaymentAllocations,
    setNotes, setShift, clearItems, reset,
  } = useSaleState();

  const homeVisitProIds = services
    .filter((s) => isGroomHomeVisitCategory(s.CatName))
    .map((s) => s.ProID);

  const addItemWithHomeVisitExclusivity = useCallback(
    (item: CartItem) => addItem(item, homeVisitProIds),
    [addItem, homeVisitProIds],
  );

  const addPackageItems = useCallback(
    (items: CartItem[], opts?: { removeIds?: string[] }) => {
      addItems(items, {
        homeVisitProIds,
        removeIds: opts?.removeIds,
      });
    },
    [addItems, homeVisitProIds],
  );

  // Booking → POS package hydration (?bookingId=)
  const [hydratePackageId, setHydratePackageId] = useState<number | null>(null);
  const [hydrateAddonProIds, setHydrateAddonProIds] = useState<number[]>([]);
  const bookingHydrateDoneRef = useRef(false);
  const [catalogTab, setCatalogTab] = useHistoryEntryState<'services' | 'packages' | 'products'>('pos-catalog-tab', 'services', (v): v is 'services' | 'packages' | 'products' => v === 'services' || v === 'packages' || v === 'products');
  const [retailProducts, setRetailProducts] = useState<CatalogProduct[]>([]);
  const [retailProductsLoading, setRetailProductsLoading] = useState(false);

  // Optional barber→cashier handoff (never required for manual POS)
  const [activeHandoffId, setActiveHandoffId] = useState<number | null>(null);
  const [handoffRepair, setHandoffRepair] = useState<{ handoffId: number; invId: number } | null>(null);
  const [handoffRepairing, setHandoffRepairing] = useState(false);
  const [handoffBanner, setHandoffBanner] = useState<string | null>(null);
  const [claimingHandoffId, setClaimingHandoffId] = useState<number | null>(null);
  const [openingBookingId, setOpeningBookingId] = useState<number | null>(null);
  const [bookingQueueRefresh, setBookingQueueRefresh] = useState(0);
  const [queueBookingId, setQueueBookingId] = useState<number | null>(null);
  const [bookingSheetOpen, setBookingSheetOpen] = useState(false);

  useEffect(() => {
    if (hydratePackageId) setCatalogTab('packages');
  }, [hydratePackageId]);

  // ───────────────── UI state ─────────────────
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddPrefill, setQuickAddPrefill] = useState<string | undefined>();
  const [completeCustomer, setCompleteCustomer] = useState<Customer | null>(null);
  const [completeCustomerMode, setCompleteCustomerMode] = useState<'complete' | 'edit'>('complete');
  const [lastUpdatedCustomer, setLastUpdatedCustomer] = useState<Customer | null>(null);
  const savingRef = useRef(false); // tracks whether the modal save succeeded
  const autoOpenedClientIdRef = useRef<number | null>(null);
  const dismissedAutoClientIdRef = useRef<number | null>(null);
  const previousCustomerIdRef = useRef<number | null>(null);
  const [saving, setSaving] = useState(false);
  const saleRequestIdRef=useRef<string|null>(null);
  const saveLockRef = useRef(false); // synchronous guard — prevents concurrent saves
  const [saveError, setSaveError] = useState('');
  const [printInvID, setPrintInvID] = useState<number | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [splitPaymentActive, setSplitPaymentActive] = useState(false);
  const [editingSaleId, setEditingSaleId] = useState<number | null>(null);
  const [versionedReissue,setVersionedReissue]=useState<{requestId:string;token:string;revisionAfter:number}|null>(null);
  const [replacementCorrectionEventId,setReplacementCorrectionEventId]=useState<string|null>(null);
  const [replacementOriginalInvoiceId,setReplacementOriginalInvoiceId]=useState<number|null>(null);
  const replacementHydrated=useRef(false);
  const [decemberQuote, setDecemberQuote] = useState<(DecemberOffer&{key:string})|null>(null);
  const [decemberProposal,setDecemberProposal]=useState<(DecemberOffer&{key:string})|null>(null);
  const [decemberSaleVersion,setDecemberSaleVersion]=useState(0);
  const [decemberGroup,setDecemberGroup]=useState<DecemberGroupContext|null>(null);
  const [decemberMember,setDecemberMember]=useState<{clientId:number;code:string}|null>(null);
  const [decemberNewCustomer,setDecemberNewCustomer]=useState<{code:string;name:string;phone:string}|null>(null);
  const [decemberBusy,setDecemberBusy] = useState(false);
  const [decemberError,setDecemberError]=useState<{key:string;message:string}|null>(null);
  const decemberKey = JSON.stringify([baseState.customer?.ClientID,viewBranch,revision,editingSaleId,baseState.items.map(i=>[i.ProID,i.EmpID,i.SPrice,i.Qty,i.Dis,i.DisVal,i.Bonus,!!i.packageMeta])]);
  const [permanentReferral,setPermanentReferral]=useState<PosReferralDraft|null>(null);
  // CUT CLUB school or university discount: one service line, held on the server for today.
  const [schoolApplied,setSchoolApplied]=useState<PosSchoolApplied&{clientId:number}|null>(null);
  const releaseSchoolHold=useCallback((a:{useId:number;clientId:number})=>{
    void fetch('/api/pos/cut-club/school/release',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
      body:JSON.stringify({clientId:a.clientId,useId:a.useId})}).catch(()=>undefined);
  },[]);
  // The hold follows the line it discounted: another customer, a removed line or a changed price or discount drops it.
  useEffect(()=>{
    if(!schoolApplied)return;
    const line=baseState.items.find(i=>i.id===schoolApplied.lineId);
    if(baseState.customer?.ClientID!==schoolApplied.clientId||!line||line.SPrice!==schoolApplied.listPrice||line.Qty!==1||Math.round(line.DisVal)!==schoolApplied.amount){
      releaseSchoolHold(schoolApplied);setSchoolApplied(null);
    }
  },[baseState.items,baseState.customer?.ClientID,schoolApplied,releaseSchoolHold]);
  const [cutClubStagingEnabled,setCutClubStagingEnabled]=useState(false);
  const [cutClubVoucherCode,setCutClubVoucherCode]=useState('');
  const cutClubKey=JSON.stringify([decemberKey,cutClubVoucherCode,baseState.discountPercent,baseState.discountValue,baseState.items.map(i=>i.id),baseState.shiftMoveId]);
  const baseLine=baseState.items[0];
  const cutClubCanPreview=cutClubStagingEnabled&&editingSaleId===null&&!!baseState.customer&&
    /^[A-Z0-9-]{6,100}$/.test(cutClubVoucherCode)&&baseState.items.length===1&&
    !!baseLine&&!baseLine.packageMeta&&baseLine.Qty===1&&baseLine.SPrice>0&&baseLine.Dis===0&&baseLine.DisVal===0&&
    baseState.discountPercent===0&&baseState.discountValue===0&&!permanentReferral&&!schoolApplied&&!decemberQuote&&!decemberProposal&&!decemberMember&&!decemberBusy;
  const {quote:cutClubQuote,busy:cutClubBusy,error:cutClubError,preview:requestCutClubPreview,cancel:cancelCutClubPreview}=useCutClubVoucherPreview({
    key:cutClubKey,eligible:cutClubCanPreview,clientId:baseState.customer?.ClientID,
    code:cutClubVoucherCode,serviceId:baseLine?.ProID,originalPrice:baseLine?.SPrice,
  });
  const cutClubApplied=!!(cutClubCanPreview&&cutClubQuote&&cutClubQuote.key===cutClubKey&&
    cutClubQuote.serviceId===baseLine?.ProID&&cutClubQuote.originalPrice===baseLine?.SPrice);
  const state=useMemo(()=>cutClubApplied?{...baseState,items:baseState.items.map(i=>({...i,Dis:100,DisVal:i.SPrice,SPriceAfterDis:0})),paymentAllocations:[]}:baseState,[baseState,cutClubApplied]);
  const totals=useMemo(()=>cutClubApplied?{...baseTotals,lineDiscountValue:baseTotals.subTotal,discountValue:baseTotals.subTotal,grandTotal:0}:baseTotals,[baseTotals,cutClubApplied]);
  const previewCutClub=async()=>{
    if(!cutClubCanPreview||cutClubBusy||saveLockRef.current)return;
    setSaveError('');
    // Keep the original payment selection/allocations untouched. The applied
    // voucher projects an empty payment list and hides collection controls;
    // cancelling it restores the original paid or split checkout.
    await requestCutClubPreview();
  };
  useEffect(()=>{
    let alive=true;
    setCutClubStagingEnabled(false);setCutClubVoucherCode('');
    if(!POS_SALE_IDEMPOTENCY_UI_ENABLED)return;
    void fetch('/api/pos/cut-club/staging-mode',{credentials:'same-origin',cache:'no-store'})
      .then(r=>r.ok?r.json():null).then(d=>{if(alive)setCutClubStagingEnabled(d?.enabled===true);})
      .catch(()=>{if(alive)setCutClubStagingEnabled(false);});
    return ()=>{alive=false;};
  },[viewBranch?.branchId,revision]);
  useEffect(()=>{setCutClubVoucherCode('');cancelCutClubPreview();},[state.customer?.ClientID,editingSaleId,cancelCutClubPreview]);
  const referralCanApply=POS_REFERRALS_UI_ENABLED&&!cutClubVoucherCode&&!permanentReferral&&!decemberQuote&&!decemberProposal&&!decemberBusy&&!decemberMember&&!saving&&editingSaleId===null&&!!state.customer&&state.items.length>0&&state.discountPercent===0&&state.discountValue===0&&state.items.every(i=>!i.packageMeta&&i.SPrice>0&&i.Qty>0&&i.Dis===0&&i.DisVal===0);
  const referralBlockReason:string|null=!state.customer?'اختار العميل الأول.'
    :editingSaleId!==null?'الإحالة مش متاحة وانت بتعدّل فاتورة قديمة.'
    :state.items.length===0?'ضيف الخدمة اللي العميل هيعملها الأول.'
    :state.items.some(i=>i.packageMeta)?'الإحالة مش بتتطبق على الباكدجات.'
    :(state.discountPercent!==0||state.discountValue!==0||state.items.some(i=>i.Dis!==0||i.DisVal!==0))?'شيل أي خصم يدوي من الفاتورة الأول.'
    :cutClubVoucherCode?'فيه قسيمة CUT CLUB على الفاتورة، والإحالة مش بتتجمع معاها.'
    :(decemberQuote||decemberProposal||decemberMember)?'فيه عرض ديسمبر على الفاتورة، والإحالة مش بتتجمع معاه.'
    :state.items.some(i=>!(i.SPrice>0&&i.Qty>0))?'فيه سطر سعره أو كميته صفر، شيله الأول.'
    :null;
  const referralStale=referralDraftStale(permanentReferral,decemberKey,state.discountPercent,totals,!!decemberQuote||!!decemberProposal);
  const clearPermanentReferral=()=>{if(saveLockRef.current)return;setPermanentReferral(null);setDiscountPercent(0);setSaveError('');};
  const decemberKeyRef=useRef(decemberKey);
  decemberKeyRef.current=decemberKey;
  const decemberHeaderRef=useRef([state.discountPercent,state.discountValue]);
  decemberHeaderRef.current=[state.discountPercent,state.discountValue];
  const clearDecember=()=>{setDecemberError(null);setDecemberProposal(null);if(decemberQuote){setDecemberQuote(null);setDiscountPercent(0);}setSaveError('');};
  const confirmDecember=()=>{
    if(cutClubVoucherCode||permanentReferral||!decemberProposal||decemberProposal.key!==decemberKey||decemberBusy||saving||editingSaleId!==null||state.discountPercent!==0||state.discountValue!==0)return;
    setDecemberQuote(decemberProposal);setDecemberProposal(null);setDiscountPercent(decemberProposal.percent);setSaveError('');
    if(decemberProposal.payableMinor===0){setSplitPaymentActive(false);setPaymentAllocations(paymentMethods.map(m=>({paymentMethodId:m.ID,amount:0})));}
  };
  const applyDecember=async()=>{
    if(cutClubVoucherCode||permanentReferral||decemberBusy||editingSaleId!==null||!state.customer||!state.items.length||state.items.some(i=>i.packageMeta)||
       state.discountPercent!==0||state.discountValue!==0)return;
    setDecemberBusy(true);setDecemberProposal(null);setDecemberError(null);setSaveError('');
    const key=decemberKey;
    try{
      const response=await fetch('/api/pos/offers/december/quote',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({clientId:state.customer.ClientID,items:state.items.map(i=>({proId:i.ProID,empId:i.EmpID,sPrice:i.SPrice,qty:i.Qty,dis:i.Dis,disVal:i.DisVal}))})});
      const q=await response.json();
      if(decemberKeyRef.current!==key||decemberHeaderRef.current.some(v=>v!==0))return;
      if(!response.ok||q.ok!==true||q.checkoutAvailable!==true||!Number.isSafeInteger(q.discountMinor)||q.discountMinor<=0||!Number.isInteger(q.percent)||q.percent<=0||q.percent>100||!Number.isSafeInteger(q.payableMinor)||q.payableMinor<0||!Array.isArray(q.rules)){
        setDecemberError({key,message:q.ok===true&&!q.checkoutAvailable?'مسار الفاتورة المجانية غير جاهز. راجع الإدارة.':decemberErrorMessage(q.code)});return;
      }
      setDecemberProposal({key,percent:q.percent,discountMinor:q.discountMinor,payableMinor:q.payableMinor,rules:q.rules});
    }catch{if(decemberKeyRef.current===key)setDecemberError({key,message:'تعذر الاتصال بخدمة عرض ديسمبر. حاول مرة أخرى.'});}finally{setDecemberBusy(false);}
  };
  const [vouchersOpen, setVouchersOpen] = useState(false);
  // CUT PASS: visits chosen from the customer's prepaid cards, each on its own 100%-off line.
  const [cutPassChosen,setCutPassChosen]=useState<ChosenPassUnit[]>([]);
  const [cutPassRefresh,setCutPassRefresh]=useState(0);
  // A visit stays chosen only while its line is still on the invoice at 100% off.
  useEffect(()=>{setCutPassChosen(prev=>{const kept=keepValidChosen(state.items,prev);return kept.length===prev.length?prev:kept;});},[state.items]);
  const cutPassChosenRef=useRef(cutPassChosen);cutPassChosenRef.current=cutPassChosen;
  const cutPassItemsRef=useRef(state.items);cutPassItemsRef.current=state.items;
  const undoCutPassUnit=useCallback((unitId:number)=>{
    const c=cutPassChosenRef.current.find(x=>x.unitId===unitId);if(!c)return;
    const line=cutPassItemsRef.current.find(l=>l.id===c.lineId);
    if(line){const t=computeServiceLineTotals({sPrice:line.SPrice,qty:line.Qty,discountPercent:0});updateItem(line.id,{Dis:t.discountPercent,DisVal:t.discountValue,SPriceAfterDis:t.netAmount});}
    setCutPassChosen(prev=>prev.filter(x=>x.unitId!==unitId));
  },[updateItem]);
  const applyCutPassUnit=useCallback((u:{unitId:number;proId:number;name:string;passName:string})=>{
    if(editingSaleId!==null){addToast('error','زيارات CUT PASS بتتستخدم في فاتورة جديدة بس');return;}
    if(state.discountPercent!==0||state.discountValue!==0){addToast('error','شيل الخصم العام الأول، زيارة الكارت مبتتجمعش معاه');return;}
    const line=findLineForPassUnit(state.items,u.proId,cutPassChosenRef.current);
    if(!line){addToast('error',`ضيف ${u.name} للفاتورة الأول من غير خصم، وبعدين استخدمها من الكارت`);return;}
    const t=computeServiceLineTotals({sPrice:line.SPrice,qty:line.Qty,discountPercent:100});
    updateItem(line.id,{Dis:t.discountPercent,DisVal:t.discountValue,SPriceAfterDis:t.netAmount});
    setCutPassChosen(prev=>[...prev,{unitId:u.unitId,proId:u.proId,lineId:line.id,name:u.name,passName:u.passName}]);
    addToast('success',`${u.name} اتحسبت من ${u.passName}`);
  },[editingSaleId,state.discountPercent,state.discountValue,state.items,updateItem,addToast]);
  // CUT PASS asked for in CUT CLUB: the card's own service goes on the invoice with the chosen barber; saving it issues the card.
  const addCutPassCard=useCallback((card:{saleProId:number;nameAr:string})=>{
    if(editingSaleId!==null){addToast('error','الكارت بيتباع في فاتورة جديدة بس');return;}
    if(state.items.some(i=>i.ProID===card.saleProId)){addToast('info',`${card.nameAr} على الفاتورة خلاص`);return;}
    const svc=services.find(s=>s.ProID===card.saleProId);
    if(!svc){addToast('error',`خدمة ${card.nameAr} مش ظاهرة في الكاشير`);return;}
    if(!state.barber){addToast('error','اختار الحلاق الأول، وبعدين ضيف الكارت');return;}
    addItemWithHomeVisitExclusivity({id:`svc-${svc.ProID}-${state.barber.EmpID}-pass-${Date.now()}`,ProID:svc.ProID,ProName:svc.ProName,
      EmpID:state.barber.EmpID,EmpName:state.barber.EmpName,SPrice:svc.SPrice1,Bonus:svc.Bonus??0,Qty:1,Dis:0,DisVal:0,SPriceAfterDis:svc.SPrice1});
    addToast('success',`${card.nameAr} اتضاف للفاتورة`);
  },[editingSaleId,state.items,state.barber,services,addItemWithHomeVisitExclusivity,addToast]);
  // Another customer: the visits chosen from the last one's card go back and their lines lose the 100%.
  const cutPassClientRef=useRef<number|null>(null);
  useEffect(()=>{
    const id=state.customer?.ClientID??null;
    if(cutPassClientRef.current!==null&&cutPassClientRef.current!==id)for(const c of cutPassChosenRef.current)undoCutPassUnit(c.unitId);
    cutPassClientRef.current=id;
  },[state.customer?.ClientID,undoCutPassUnit]);
  // CUT STORE: an online order paid here. Its products go on the invoice at the order's prices; saving closes the order.
  const [storeOrder,setStoreOrder]=useState<{orderId:number;lineIds:string[]}|null>(null);
  const [storeOrderRefresh,setStoreOrderRefresh]=useState(0);
  // CUT STORE «آخر زيارة»: products the barber used and a tip, saved after the invoice (never stock).
  const [visitProducts,setVisitProducts]=useState<{clientId:number|null;proIds:number[];tip:string}>({clientId:null,proIds:[],tip:''});
  useEffect(()=>{setStoreOrder(prev=>prev&&!state.items.some(i=>prev.lineIds.includes(i.id))?null:prev);},[state.items]);
  const clearStoreOrder=useCallback(()=>{
    if(storeOrder)removeItems(state.items.filter(i=>storeOrder.lineIds.includes(i.id)).map(i=>i.id));
    setStoreOrder(null);
  },[storeOrder,state.items,removeItems]);
  const [invoiceSheetOpen, setInvoiceSheetOpen] = useState(false);
  const [isPaymentTransferOpen, setIsPaymentTransferOpen] = useState(false);
  const [isQuickExpenseOpen, setIsQuickExpenseOpen] = useState(false);
  const [isQuickIncomeOpen, setIsQuickIncomeOpen] = useState(false);
  const [isTipsOpen, setIsTipsOpen] = useState(false);
  const [isQuickWhatsAppOpen, setIsQuickWhatsAppOpen] = useState(false);
  const [isRecentInvoicesOpen, setIsRecentInvoicesOpen] = useState(false);

  const {
    team: teamAttendance,
    date: attendanceDate,
    loading: attendanceLoading,
    error: attendanceError,
    attendanceMap,
    refresh: refreshAttendance,
  } = useTeamAttendance(viewBranch?.branchId);

  // ───────────────── Wrap setCustomer ─────────────────
  const setCustomer = useCallback((c: Customer | null) => {
    cancelCutClubPreview();
    setCustomerBase(c);
    setCutClubVoucherCode('');
    if (!c) setVouchersOpen(false);
  }, [setCustomerBase,cancelCutClubPreview]);
  const loadStoreOrder=useCallback((o:PosStoreOrder)=>{
    if(editingSaleId!==null){addToast('error','طلب المتجر بيتقفل في فاتورة جديدة بس');return;}
    const stamp=Date.now();
    const lines=o.lines.map((l,i)=>({id:`store-${o.orderId}-${l.proId}-${stamp}-${i}`,ProID:l.proId,ProName:l.sizeLabel?`${l.name} ${l.sizeLabel}`:l.name,
      EmpID:0,EmpName:'بيع تجزئة',SPrice:l.unitPrice,Bonus:0,Qty:l.qty,Dis:0,DisVal:0,SPriceAfterDis:l.unitPrice}));
    addItems(lines);
    // The order's customer goes on the invoice so CUT CLUB coins are earned by the usual sale rule.
    if(o.clientId&&!state.customer)setCustomer({ClientID:o.clientId,Name:o.customerName,Mobile:o.customerPhone,BirthDate:null,Address:null,
      RegisterDate:null,Notes:null,CameFrom:null,CameFromDetails:null,ReferralCode:null});
    else if(o.clientId&&state.customer&&state.customer.ClientID!==o.clientId)addToast('error',`العميل في الفاتورة مش صاحب طلب ${o.orderNumber}`);
    setStoreOrder({orderId:o.orderId,lineIds:lines.map(l=>l.id)});
    addToast('success',`طلب ${o.orderNumber} في الفاتورة`);
  },[editingSaleId,addItems,addToast,state.customer,setCustomer]);

  const clearHandoffLoad = useCallback(() => {
    setActiveHandoffId(null);
    setHandoffBanner(null);
    clearItems();
    setCustomer(null);
  }, [clearItems, setCustomer]);

  // One loader for both doors into a booked sale: the barber inbox (claim) and the
  // bookings queue (open). Same cart, vouchers, offers and handoff link either way.
  const loadBookingIntoCart = useCallback(
    async (opts: { url: string; handoffId: number | null; bookingId?: number; fromQueue: boolean }) => {
      const failMessage = opts.fromQueue ? 'تعذر فتح الحجز' : 'تعذر تحميل طلب الحلاق';
      if (opts.fromQueue && opts.bookingId) setOpeningBookingId(opts.bookingId);
      else if (opts.handoffId) setClaimingHandoffId(opts.handoffId);
      try {
        const res = await fetch(opts.url, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) {
          addToast('error', data.error || failMessage);
          return false;
        }
        const handoffId = Number(data.handoffId) || Number(opts.handoffId) || 0;
        clearItems();
        if (data.customer?.ClientID) {
          setCustomer(data.customer as Customer);
        } else if (data.client?.ClientID) {
          setCustomer({
            ClientID: Number(data.client.ClientID),
            Name: String(data.client.Name ?? 'عميل'),
            Mobile: data.client.Mobile != null ? String(data.client.Mobile) : null,
            BirthDate: null,
            Address: null,
            RegisterDate: null,
            Notes: null,
            CameFrom: null,
            CameFromDetails: null,
            ReferralCode: null,
          });
        } else {
          setCustomer(null);
        }
        const empId = Number(data.empId);
        const empName = String(data.empName ?? 'حلاق');
        const matchedBarber =
          barbers.find((b) => b.EmpID === empId) ||
          otherEmployees.find((b) => b.EmpID === empId) ||
          null;
        if (matchedBarber) setBarber(matchedBarber);
        else if (Number.isInteger(empId) && empId > 0) {
          setBarber({ EmpID: empId, EmpName: empName } as Barber);
        }

        const lines = Array.isArray(data.lines) ? data.lines : [];
        const cartItems: CartItem[] = lines.map(
          (
            line: {
              ProID: number;
              ProName: string;
              EmpID: number;
              EmpName: string;
              SPrice: number;
              Bonus: number;
              Qty: number;
            },
            index: number,
          ) => {
            const qty = Math.max(1, Number(line.Qty) || 1);
            const sPrice = Number(line.SPrice) || 0;
            return {
              id: `handoff-${handoffId}-${line.ProID}-${index}`,
              ProID: Number(line.ProID),
              ProName: String(line.ProName ?? 'خدمة'),
              EmpID: Number(line.EmpID) || empId,
              EmpName: String(line.EmpName ?? empName),
              SPrice: sPrice,
              Bonus: Number(line.Bonus) || 0,
              Qty: qty,
              Dis: 0,
              DisVal: 0,
              SPriceAfterDis: sPrice * qty,
            };
          },
        );
        // Vouchers the customer chose while booking: mark each used (same call as the
        // vouchers modal), then apply the exact amount the customer saw when booking.
        let finalItems = cartItems;
        const heldVouchers: UsedHeldVoucher[] = Array.isArray(data.bookingVouchers) ? data.bookingVouchers : [];
        if (heldVouchers.length && data.client?.ClientID && cartItems.length) {
          const used: UsedHeldVoucher[] = [];
          for (const v of heldVouchers) {
            // Marked used by an earlier load of this same booking whose sale wasn't saved.
            if ((v as { alreadyUsed?: boolean }).alreadyUsed === true) { used.push(v); continue; }
            try {
              const r = await fetch('/api/pos/client-inventory/use', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ inventoryId: v.inventoryId, bookingId: Number(data.bookingId) || undefined, notes: 'From booking' }),
              });
              const j = await r.json().catch(() => null);
              if (r.ok && j?.ok) used.push(v);
            } catch { /* voucher stays with the customer */ }
          }
          if (used.length) {
            const res = applyHeldVouchersToLines(cartItems, used);
            finalItems = res.lines;
            if (res.applied.length) addToast('success', `قسيمة الحجز اتطبقت: ${res.applied.map((v) => v.nameAr).join('، ')}`);
            if (res.skipped.length) addToast('error', `اتسجل استخدام ${res.skipped.map((v) => v.nameAr).join('، ')} بس مفيش سطر مناسب. طبّق الخصم يدوي`);
          }
        }
        // Monthly offers and gifts the booking earns: discount its line, add the gift at 100% off.
        const offers: PosBookingOffer[] = Array.isArray(data.bookingOffers) ? data.bookingOffers : [];
        if (offers.length && finalItems.length) {
          const res = applyBookingOffersToLines(finalItems, offers);
          finalItems = res.lines;
          for (const g of res.gifts) {
            const t = giftLineTotals(g.amount);
            finalItems = [
              ...finalItems,
              {
                id: `handoff-${handoffId}-gift-${g.offerId}`,
                ProID: g.proId,
                ProName: g.nameAr,
                EmpID: empId,
                EmpName: empName,
                SPrice: g.amount,
                Bonus: 0,
                Qty: 1,
                Dis: t.discountPercent,
                DisVal: t.discountValue,
                SPriceAfterDis: t.netAmount,
              },
            ];
          }
          const names = [...res.applied, ...res.gifts].map((o) => o.nameAr);
          if (names.length) addToast('success', `عرض الحجز اتطبق: ${names.join('، ')}`);
        }
        if (finalItems.length) addItems(finalItems, { homeVisitProIds });
        // The customer's usual way to pay, from their last paid visit (cashier can change it).
        const preferred = Number(data.preferredPaymentMethodId);
        if (opts.fromQueue && Number.isSafeInteger(preferred) && preferred > 0 &&
            paymentMethods.some((m) => m.ID === preferred)) {
          setPaymentMethod(preferred);
        }
        setActiveHandoffId(handoffId || null);
        setQueueBookingId(Number(data.bookingId) || opts.bookingId || null);
        setHandoffBanner(
          `${opts.fromQueue ? 'من الحجز' : 'من حجز الحلاق'} · ${empName}${data.startTime ? ` · ${data.startTime}` : ''}`,
        );
        setCatalogTab('services');
        addToast('success', opts.fromQueue ? 'الفاتورة جاهزة من الحجز' : 'تم تحميل طلب الحلاق في الكارت');
        return true;
      } catch {
        addToast('error', failMessage);
        return false;
      } finally {
        setClaimingHandoffId(null);
        setOpeningBookingId(null);
      }
    },
    [
      addItems,
      addToast,
      barbers,
      clearItems,
      homeVisitProIds,
      otherEmployees,
      paymentMethods,
      setBarber,
      setCustomer,
      setPaymentMethod,
    ],
  );

  const handleClaimHandoff = useCallback(
    async (handoffId: number) => {
      await loadBookingIntoCart({ url: `/api/pos/barber-handoffs/${handoffId}/claim`, handoffId, fromQueue: false });
    },
    [loadBookingIntoCart],
  );

  const handleOpenBooking = useCallback(
    async (bookingId: number) => {
      if (editingSaleId !== null) {
        addToast('error', 'خلّص تعديل الفاتورة المفتوحة الأول، وبعدين افتح الحجز');
        return false;
      }
      if (state.items.length > 0 && !window.confirm('الكارت فيه خدمات. تفتح الحجز مكانها؟')) return false;
      return loadBookingIntoCart({ url: `/api/pos/booking-queue/${bookingId}/open`, handoffId: null, bookingId, fromQueue: true });
    },
    [addToast, editingSaleId, loadBookingIntoCart, state.items.length],
  );

  // One queue for the page: the button shows in both layouts, the list opens in a side panel.
  const bookingQueue = useBookingQueue(Boolean(shift?.ID), bookingQueueRefresh);
  const markBookingsSeen = bookingQueue.markSeen;
  const openBookingSheet = useCallback(() => { markBookingsSeen(); setBookingSheetOpen(true); }, [markBookingsSeen]);

  const repairPaidHandoff = useCallback(async () => {
    if (!handoffRepair || handoffRepairing) return;
    setHandoffRepairing(true);
    try {
      const response = await fetch(
        '/api/pos/barber-handoffs/' + handoffRepair.handoffId + '/reconcile',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invId: handoffRepair.invId, invType: 'مبيعات' }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'تعذر الإصلاح');
      setHandoffRepair(null);
      addToast('success', 'تم ربط الحجز بالفاتورة المدفوعة بدون تكرار التحصيل');
    } catch (error) {
      addToast('error', error instanceof Error ? error.message : 'تعذر إصلاح ربط الحجز');
    } finally {
      setHandoffRepairing(false);
    }
  }, [handoffRepair, handoffRepairing, addToast]);

  // Payment and its handoff reference are persisted on the invoice. This
  // read-only inbox recovers orphaned links even after the cashier reloads.
  useEffect(() => {
    if (!shift?.ID) return;
    let mounted = true;
    const load = async () => {
      try {
        const res = await fetch('/api/pos/barber-handoffs/recovery', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json() as {
          items?: Array<{ handoffId: number; invId: number }>;
        };
        const first = data.items?.[0];
        if (mounted && first) {
          setHandoffRepair(current => current ?? {
            handoffId: first.handoffId,
            invId: first.invId,
          });
        }
      } catch {
        // A recovery query outage must never interrupt normal POS checkout.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [shift?.ID]);

  // ───────────────── Auto-open completion modal for incomplete customers ─────────────────
  const handleCloseCompleteModal = useCallback(() => {
    if (completeCustomer && !savingRef.current) {
      dismissedAutoClientIdRef.current = completeCustomer.ClientID;
    }
    setCompleteCustomer(null);
  }, [completeCustomer]);

  const handleCompleteCustomerUpdated = useCallback((updated: Customer) => {
    savingRef.current = true;
    setCustomer(updated);
    setLastUpdatedCustomer(updated);
    setCompleteCustomer(null);
    // After a successful save the customer is no longer incomplete, so reset the guard
    requestAnimationFrame(() => { savingRef.current = false; });
  }, [setCustomer]);

  useEffect(() => {
    const c = state.customer;
    const currentId = c?.ClientID ?? null;

    if (currentId !== previousCustomerIdRef.current) {
      // Customer selection changed (or cleared) — reset per-customer tracking
      autoOpenedClientIdRef.current = null;
      dismissedAutoClientIdRef.current = null;
      previousCustomerIdRef.current = currentId;
    }

    if (!c || !currentId || editingSaleId !== null) return;

    const incomplete = isCustomerIncomplete(c);
    if (!incomplete) return;

    if (autoOpenedClientIdRef.current === currentId) return;
    if (dismissedAutoClientIdRef.current === currentId) return;

    setCompleteCustomerMode('complete');
    setCompleteCustomer(c);
    autoOpenedClientIdRef.current = currentId;
  }, [state.customer, editingSaleId]);

  // ───────────────── Sync shift from session into sale state ─────────────────
  useEffect(() => {
    setShift(shift?.ID ?? null);
  }, [shift, setShift]);

  // ───────────────── Hydrate groom package from booking (?bookingId=) ─────────────────
  useEffect(() => {
    if (bookingHydrateDoneRef.current) return;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const bookingIdRaw = params.get('bookingId');
    if (!bookingIdRaw) return;
    const bookingId = Number(bookingIdRaw);
    if (!Number.isInteger(bookingId) || bookingId <= 0) return;

    bookingHydrateDoneRef.current = true;
    (async () => {
      try {
        const res = await fetch(`/api/pos/groom-packages/from-booking/${bookingId}`);
        const data = await res.json();
        if (!res.ok) {
          addToast('error', data.error || 'تعذر تحميل باقة الحجز');
          return;
        }
        if (!data.hasPackage) {
          addToast('info', 'هذا الحجز لا يحتوي على باقة عريس');
          return;
        }
        setHydratePackageId(Number(data.packageId));
        setHydrateAddonProIds(
          Array.isArray(data.addonProIds) ? data.addonProIds.map(Number) : [],
        );
        if (data.metadataNote) {
          setNotes(String(data.metadataNote));
        }
        // Prefer assigned barber from booking when available in carousel
        if (data.assignedEmpId && barbers.length) {
          const match = barbers.find((b) => b.EmpID === Number(data.assignedEmpId));
          if (match) setBarber(match);
        }
        addToast(
          'info',
          `تم تحميل باقة الحجز: ${data.nameAr || data.nameEn || data.packageId}`,
        );
      } catch {
        addToast('error', 'تعذر تحميل باقة الحجز');
      }
    })();
  }, [addToast, barbers, setBarber, setNotes]);

  // ───────────────── Retail products (branch stock) ─────────────────
  const loadRetailProducts = useCallback(async () => {
    setRetailProductsLoading(true);
    try {
      const res = await fetch('/api/inventory/branch', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !Array.isArray(data.items)) {
        setRetailProducts([]);
        return;
      }
      type BranchStockApiItem = {
        productId: number | string;
        name?: string | null;
        productCode?: string | null;
        barcode?: string | null;
        sellingPrice?: number | string | null;
        imageUrl?: string | null;
        stockStatus?: string;
        inventory?: { qtyOnHand?: number | string | null; reservedOnline?: number | string | null };
      };
      const mapped: CatalogProduct[] = (data.items as BranchStockApiItem[]).map((it) => ({
        ProID: Number(it.productId),
        ProName: String(it.name ?? ''),
        ProNameAr: it.name ?? null,
        ProductCode: it.productCode ?? null,
        Barcode: it.barcode ?? null,
        SPrice1: Number(it.sellingPrice ?? 0),
        ImageUrl: it.imageUrl ?? null,
        qtyOnHand: Number(it.inventory?.qtyOnHand ?? 0),
        reservedOnline: Number(it.inventory?.reservedOnline ?? 0) || 0,
        stockStatus: it.stockStatus === 'out' || it.stockStatus === 'low' ? it.stockStatus : 'ok',
      }));
      setRetailProducts(mapped);
    } catch {
      setRetailProducts([]);
    } finally {
      setRetailProductsLoading(false);
    }
  }, []);

  // Retail line: no barber needed. Guards against selling more than the branch holds.
  const addRetailProductItem = useCallback(
    (item: CartItem) => {
      const product = retailProducts.find((p) => p.ProID === item.ProID);
      if (product) {
        const inCart = state.items
          .filter((i) => i.ProID === item.ProID && i.EmpID === 0)
          .reduce((sum, i) => sum + (Number(i.Qty) || 0), 0);
        if (inCart + (Number(item.Qty) || 1) > product.qtyOnHand) {
          addToast('error', `الكمية المتاحة من "${item.ProName}" في الفرع هي ${product.qtyOnHand} فقط`);
          return;
        }
        // Units held for CUT STORE orders waiting here stay for those customers; their order loads on its own.
        const held = product.reservedOnline ?? 0;
        if (held > 0 && inCart + (Number(item.Qty) || 1) > product.qtyOnHand - held) {
          addToast('error', `فيه ${held} من "${item.ProName}" محجوزين لطلبات المتجر، المتاح للبيع هنا ${Math.max(0, product.qtyOnHand - held)}`);
          return;
        }
      }
      addItem(item);
    },
    [retailProducts, state.items, addItem, addToast],
  );

  // ───────────────── Load branch-scoped lookup data when ViewBranch changes ─────────────────
  useEffect(() => {
    if (sessionLoading || viewBranch?.branchId == null) return;

    // Keep previous catalog on same-branch refetch (Back/Forward remount,
    // session revision) so counts/empty states don't flash; only a real
    // branch switch clears, so wrong-branch items can't be added.
    const branchChanged = catalogBranchRef.current !== viewBranch.branchId;
    catalogBranchRef.current = viewBranch.branchId;
    if (branchChanged) {
      setBarbers([]);
      setOtherEmployees([]);
      setServices([]);
      setRetailProducts([]);
    }
    setCatalogLoading(true);
    setOtherEmployeesLoading(true);

    const loadJson = (url: string) => fetchWithTimeout(url).then((r) => r.json()).catch(() => null);
    void Promise.allSettled([
      loadJson('/api/barbers?scope=barber').then((d) => {
        if (Array.isArray(d)) setBarbers(d);
      }),
      loadJson('/api/services').then((d) => {
        if (Array.isArray(d)) setServices(d);
      }),
    ]).finally(() => setCatalogLoading(false));
    void loadJson('/api/barbers?scope=other')
      .then((d) => {
        if (Array.isArray(d)) setOtherEmployees(d);
      })
      .finally(() => setOtherEmployeesLoading(false));
    void loadJson('/api/payment-methods').then((d) => {
      if (Array.isArray(d)) setPaymentMethods(d);
    });
    void loadRetailProducts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionLoading, viewBranch?.branchId, revision]);

  // ───────────────── Fresh invoice when ViewBranch changes ─────────────────
  useEffect(() => {
    if (sessionLoading || viewBranch?.branchId == null) return;
    reset();
    setProductSeller(null);
    setCutClubVoucherCode('');
    setEditingSaleId(null); setVersionedReissue(null); setReplacementCorrectionEventId(null); setReplacementOriginalInvoiceId(null);
    setSplitPaymentActive(false);
    setSaveError('');
    setVouchersOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewBranch?.branchId]);

  // ───────────────── Auto-select default payment method when methods load ─────────────────
  useEffect(() => {
    if (paymentMethods.length === 0) return;
    // Only initialize if no method is selected yet (don't override edit-loaded state)
    if (state.paymentMethodId !== null) return;
    const cashMethod = paymentMethods.find(m =>
      m.Name?.toLowerCase().includes('كاش') ||
      m.Name?.toLowerCase() === 'cash'
    ) || paymentMethods[0];
    if (!cashMethod) return;
    console.log('[payment] loaded paymentMethods:', paymentMethods.map(m => `${m.ID}:${m.Name}`));
    setPaymentMethod(cashMethod.ID);
    const allocs = paymentMethods.map(m => ({
      paymentMethodId: m.ID,
      amount: m.ID === cashMethod.ID ? totals.grandTotal : 0,
    }));
    setPaymentAllocations(allocs);
    console.log('[payment] selectedPaymentMethodId after init:', cashMethod.ID);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentMethods]);

  // ───────────────── Keep single-payment allocation in sync with grand total ─────────────────
  useEffect(() => {
    if (splitPaymentActive || cutClubApplied) return;
    if (state.paymentMethodId === null) return;
    if (paymentMethods.length === 0) return;
    // Only update if currently a single full-amount allocation (not a manual split)
    const activeCount = state.paymentAllocations.filter(pa => pa.amount > 0).length;
    if (activeCount > 1) return;
    const allocs = paymentMethods.map(m => ({
      paymentMethodId: m.ID,
      amount: m.ID === state.paymentMethodId ? totals.grandTotal : 0,
    }));
    setPaymentAllocations(allocs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totals.grandTotal, state.paymentMethodId, cutClubApplied]);

  // Independent retail seller: never infer from the cashier or service barber.
  const [productSeller,setProductSeller]=useState<{branchId:number;employeeId:number}|null>(null);
  const productOnly=isKnownRetailOnly(state.items,retailProducts.map(p=>p.ProID));
  const [productRelease,setProductRelease]=useState<{branchId:number;state:ProductTargetReleaseState}|null>(null);
  useEffect(()=>{
    const branchId=viewBranch?.branchId;if(sessionLoading||!branchId)return;
    const controller=new AbortController();setProductRelease(null);
    void fetch('/api/sales/product-target-availability?expectedBranchId='+branchId,{cache:'no-store',signal:controller.signal})
      .then(async response=>{if(!response.ok)return;const data=await response.json();
        if(!controller.signal.aborted&&data.branchId===branchId&&['off','ready','blocked'].includes(data.state))
          setProductRelease({branchId,state:data.state});}).catch(()=>{});
    return()=>controller.abort();
  },[viewBranch?.branchId,sessionLoading,revision]);
  const productReleaseState=productRelease?.branchId===viewBranch?.branchId?productRelease?.state??'off':'off';
  const productSellerRequired=productReleaseState==='ready'&&productOnly&&editingSaleId===null;
  const sellerOptions=productSellerOptions([...barbers,...otherEmployees]);
  const productSellerEmpId=productSeller?.branchId===viewBranch?.branchId&&sellerOptions.some(option=>option.EmpID===productSeller?.employeeId)
    ?productSeller?.employeeId??null:null;
  useEffect(()=>{
    setProductSeller(null);
  },[viewBranch?.branchId,editingSaleId,productOnly]);

  // ───────────────── Save sale ─────────────────
  const handleSave = useCallback(async (forcePrint = false, source = 'unknown') => {
    if (saveLockRef.current) {
      console.warn('[POS SAVE] Duplicate save blocked', { source });
      return;
    }

    if(replacementCorrectionEventId && !window.confirm('هل تم تحصيل المبلغ الجديد فعليًا مرة أخرى بنفس طريقة الدفع؟'))return;
    const correctionReason=editingSaleId!==null ? window.prompt(versionedReissue?'سبب تصحيح وإعادة إصدار نسخة بنفس الرقم والتحصيل (بدون رد أو تحصيل جديد)':'سبب تعديل الفاتورة')?.trim() : undefined;
    if(editingSaleId!==null && !correctionReason){setSaveError('سبب تعديل الفاتورة مطلوب');return;}
    saveLockRef.current = true;
    setSaving(true);
    setSaveError('');

    // An uncertain POST may already be committed even after the original shift closes.
    if (!(POS_SALE_IDEMPOTENCY_UI_ENABLED && editingSaleId===null && (saleRequestIdRef.current||hasUnresolvedSaleRequest())) && !(await ensureShiftWrite())) {
      saveLockRef.current = false;
      setSaving(false);
      return;
    }

    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log('[POS SAVE] START', { requestId, source });

    if (state.items.length === 0) { setSaveError('يجب إضافة خدمة واحدة على الأقل'); saveLockRef.current = false; setSaving(false); return; }
    if(productReleaseState==='blocked'&&productOnly&&editingSaleId===null&&!saleRequestIdRef.current){
      setSaveError('تسجيل مبيعات المنتجات متوقف للمراجعة؛ راجع الإدارة.');saveLockRef.current=false;setSaving(false);return;
    }
    if(productSellerRequired&&(!POS_SALE_IDEMPOTENCY_UI_ENABLED||productSellerEmpId===null)){
      setSaveError('اختار بائع المنتجات في الفرع قبل الحفظ؛ لو فيه طلب سابق غير مؤكد راجع سجل الفواتير.');
      saveLockRef.current=false;setSaving(false);return;
    }
    if(permanentReferral&&(referralStale||!POS_REFERRALS_UI_ENABLED||editingSaleId!==null)){
      setSaveError('اتغيرت الفاتورة. ألغِ خصم الإحالة وأعد فحصه قبل الحفظ.');saveLockRef.current=false;setSaving(false);return;
    }
    if(decemberMember?.clientId===state.customer?.ClientID&&decemberMember&&!decemberQuote){
      setSaveError('طبّق خصم ديسمبر أولًا، أو اختار متابعة بدون العرض من قسم ديسمبر.');
      saveLockRef.current=false;setSaving(false);return;
    }
    if(cutClubVoucherCode&&(!cutClubStagingEnabled||editingSaleId!==null||!state.customer||permanentReferral||decemberQuote||decemberProposal||decemberMember||decemberBusy||state.items.some(i=>i.packageMeta)||state.discountPercent!==0||state.discountValue!==0)){
      setSaveError('ألغِ القسيمة أو الإحالة أو العرض الآخر قبل حفظ الفاتورة.');saveLockRef.current=false;setSaving(false);return;
    }
    if(cutClubVoucherCode&&(!cutClubApplied||cutClubBusy)){
      setSaveError('تحقق من القسيمة والخدمة قبل حفظ الفاتورة.');saveLockRef.current=false;setSaving(false);return;
    }
    const decemberZero = !!decemberQuote && totals.grandTotal === 0 && decemberQuote.percent===100;
    const zeroCollection=decemberZero||cutClubApplied;
    // A 100% discount (CUT PASS visit, full discount) leaves nothing to collect: the invoice
    // saves at 0 with the chosen payment method on its header and no payment amounts.
    const plainZeroTotal=!zeroCollection&&Math.round(totals.grandTotal*100)===0;
    if (state.paymentMethodId === null && !zeroCollection) { setSaveError('اختر طريقة الدفع'); saveLockRef.current = false; setSaving(false); return; }

    if(decemberProposal?.key===decemberKey){setSaveError('راجع خصم ديسمبر وطبّقه أو ألغِ المعاينة قبل الحفظ.');saveLockRef.current=false;setSaving(false);return;}
    if(decemberBusy || (decemberQuote && (editingSaleId!==null || decemberQuote.key!==decemberKey ||
      state.discountPercent!==decemberQuote.percent || Math.round(totals.headerDiscountValue*100)!==decemberQuote.discountMinor))){
      setSaveError('اتغيرت الفاتورة أو الخصم. ألغِ خصم ديسمبر وأعد احتسابه قبل الحفظ.');
      saveLockRef.current=false;setSaving(false);return;
    }
    // Validate split payment totals
    const totalAllocated = state.paymentAllocations.reduce((sum, pa) => sum + pa.amount, 0);
    const remaining = totals.grandTotal - totalAllocated;
    if (Math.abs(remaining) > 0.01) {
      setSaveError(`إجمالي المدفوع (${totalAllocated.toFixed(2)}) لا يساوي إجمالي الفاتورة (${totals.grandTotal.toFixed(2)})`);
      saveLockRef.current = false; setSaving(false);
      return;
    }

    // Determine main payment method (largest amount)
    const sortedAllocations = [...state.paymentAllocations].sort((a, b) => b.amount - a.amount);
    const mainPayment = plainZeroTotal&&state.paymentMethodId!==null
      ? {paymentMethodId:state.paymentMethodId,amount:0}
      : sortedAllocations[0] ?? (zeroCollection?{paymentMethodId:0,amount:0}:undefined);
    if (!mainPayment || (!zeroCollection && !plainZeroTotal && mainPayment.amount <= 0)) {
      setSaveError('يجب إدخال مبلغ لطريقة دفع واحدة على الأقل');
      saveLockRef.current = false; setSaving(false);
      return;
    }

    try {
      // Build payment allocations for API
      const activeAllocations = state.paymentAllocations.filter(pa => pa.amount > 0);
      const payCash = state.paymentAllocations.find(pa => {
        const method = paymentMethods.find(m => m.ID === pa.paymentMethodId);
        return method?.Name?.toLowerCase().includes('كاش') && pa.amount > 0;
      })?.amount || 0;
      const payVisa = state.paymentAllocations.find(pa => {
        const method = paymentMethods.find(m => m.ID === pa.paymentMethodId);
        return (method?.Name?.toLowerCase().includes('فيزا') || method?.Name?.toLowerCase().includes('كارت')) && pa.amount > 0;
      })?.amount || 0;

      const packageNotes = [
        ...new Set(
          state.items
            .filter((i) => i.packageMeta?.role === 'anchor' && i.packageMeta.metadataNote)
            .map((i) => i.packageMeta!.metadataNote!),
        ),
      ].join(' ');
      const baseNotes = state.customer
        ? `مبيعات / ${state.customer.Name}`
        : 'مبيعات';
      const payload = {
        ...(editingSaleId!==null ? {reason:correctionReason} : {}),
        ...(versionedReissue?{correctionMode:'same_money_reissue',versionRequestId:versionedReissue.requestId,expectedRevisionToken:versionedReissue.token}:{}),
        ...(replacementCorrectionEventId ? {replacementCorrectionEventId} : {}),
        clientId: state.customer?.ClientID || null,
        ...(productSellerRequired&&productSellerEmpId!==null?{productSellerEmpId}:{}),
        items: state.items.map(i => ({
          proId: i.ProID,
          empId: i.EmpID,
          sPrice: i.SPrice,
          bonus: i.Bonus,
          qty: i.Qty,
          dis: i.Dis,
          disVal: i.DisVal,
          sPriceAfterDis: i.SPriceAfterDis,
          notes: i.ProName,
        })),
        subTotal: totals.subTotal,
        dis: decemberQuote || permanentReferral ? 0 : state.discountPercent,
        disVal: decemberQuote || permanentReferral ? 0 : state.discountValue,
        ...referralDraftPayload(permanentReferral),
        ...(decemberQuote ? {decemberExam:{expectedDiscountMinor:decemberQuote.discountMinor}} : {}),
        grandTotal: totals.grandTotal,
        totalBonus: totals.totalBonus,
        totalQty: totals.totalQty,
        paymentMethodId: zeroCollection ? null : mainPayment.paymentMethodId,
        paymentAllocations: activeAllocations,
        payCash,
        payVisa,
        notes: baseNotes.slice(0, 100),
        // Full [groomPackage] metadata (Notes is NVARCHAR(100) — too short)
        notes2: packageNotes,
        handoffId: activeHandoffId,
        cutClubVoucherCode:cutClubStagingEnabled&&editingSaleId===null?cutClubVoucherCode.trim().toUpperCase()||undefined:undefined,
        ...(editingSaleId===null&&cutPassChosen.length?{cutPassUnitIds:cutPassChosen.map(c=>c.unitId)}:{}),
        ...(editingSaleId===null&&storeOrder?{commerceOrderId:storeOrder.orderId}:{}),
        ...(POS_SALE_IDEMPOTENCY_UI_ENABLED&&editingSaleId===null?{requestId:saleRequestIdRef.current??(saleRequestIdRef.current=acquirePendingSaleRequestId(null))}:{}),
      };

      // Use PUT for editing, POST for new sale
      const isEditing = editingSaleId !== null;
      const url = isEditing ? `/api/sales/${editingSaleId}` : '/api/sales';
      const method = isEditing ? 'PUT' : 'POST';

      let res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      // Paid invoice whose total changed: the server asks the cashier to confirm the refund / extra
      // collection once, then records the difference itself on the open shift.
      if (isEditing && res.status === 409) {
        const data = await res.clone().json().catch(() => null);
        const diff = data?.code === 'PAYMENT_DIFFERENCE_CONFIRM' ? data.paymentDifference : null;
        if (diff && (diff.direction === 'refund' || diff.direction === 'collect') && Number(diff.amount) > 0) {
          if (!window.confirm(String(data.confirmText || ''))) { setSaveError('لم يتم حفظ التعديل'); return; }
          res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, paymentDifferenceConfirmed: { direction: diff.direction, amount: Number(diff.amount) } }),
          });
        }
      }

      if (!res.ok) {
        const data = await res.json();
        setSaveError(typeof data.error==='string'&&data.error.startsWith('DECEMBER_')?decemberErrorMessage(data.error):data.error || 'خطأ في حفظ الفاتورة');
        return;
      }

      const result = await res.json();
      const savedInvID: number = result.invID;
      if(!Number.isSafeInteger(savedInvID)||savedInvID<=0)throw Error('Unconfirmed sale');
      if(POS_SALE_IDEMPOTENCY_UI_ENABLED&&!isEditing){saleRequestIdRef.current=null;clearPendingSaleRequestId();}
      setPrintInvID(savedInvID);
      if (result.handoffSync === 'needs_reconciliation' && activeHandoffId) {
        setHandoffRepair({ handoffId: activeHandoffId, invId: savedInvID });
        addToast('error', 'الفاتورة اتحفظت فعلًا، لكن ربط الحجز محتاج مراجعة — ما تحفظش فاتورة تانية');
      }

      const savedReferral=!isEditing&&permanentReferral&&'code' in permanentReferral?permanentReferral:null;
      if(!isEditing&&schoolApplied){
        const a=schoolApplied;
        void fetch('/api/pos/cut-club/school/link',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
          body:JSON.stringify({clientId:a.clientId,useId:a.useId,invId:savedInvID})}).catch(()=>undefined);
      }
      setSchoolApplied(null);
      const vp=visitProducts;
      if(!isEditing&&state.customer&&vp.clientId===state.customer.ClientID&&(vp.proIds.length||vp.tip.trim())){
        void fetch('/api/pos/visit-products',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
          body:JSON.stringify({invId:savedInvID,proIds:vp.proIds,tipAr:vp.tip})}).catch(()=>undefined);
      }
      setVisitProducts({clientId:null,proIds:[],tip:''});
      // Reset everything (customer, barber, items, discount, payment, edit mode)
      reset();
      setProductSeller(null);
      setCutPassChosen([]);
      setCutPassRefresh(x=>x+1);
      setStoreOrder(null);
      setStoreOrderRefresh(x=>x+1);
      setCutClubVoucherCode('');
      setPermanentReferral(null);
      setDecemberQuote(null);
      setDecemberProposal(null);
      setDecemberError(null);
      setDecemberMember(null);
      setDecemberSaleVersion(v=>v+1);
      if (activeHandoffId) setBookingQueueRefresh(v=>v+1);
      setActiveHandoffId(null);
      setHandoffBanner(null);
      setEditingSaleId(null); setVersionedReissue(null); setReplacementCorrectionEventId(null); setReplacementOriginalInvoiceId(null);
      setSplitPaymentActive(false);
      setSaveError('');

      // Show success toast
      addToast('success', isEditing ? 'تم تحديث الفاتورة بنجاح' : savedReferral
        ? `تم حفظ الفاتورة وكود الإحالة اتسجل: العميل أخد خصم ${savedReferral.percent}%${savedReferral.dynamicQuote?.unit==='COINS'?`، وصاحب الكود هياخد ${savedReferral.dynamicQuote.awardUnits} كوين وشجرته كبرت`:'، وصاحب الكود هياخد مكافأته'}`
        : 'تم حفظ الفاتورة بنجاح');
      invalidateRecentInvoicesCache();
      void loadRetailProducts(); // stock changed after sale

      if (forcePrint || isEditing || zeroCollection) {
        // Double-click (forcePrint) or edit always opens the browser modal directly
        setPrintOpen(true);
      } else {
        // New sale: try local print service first, fall back to browser modal
        const printData: PrintReceiptData = {
          invID: savedInvID,
          invDate: result.invDate || new Date().toISOString(),
          invTime: result.invTime || new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
          customerName: state.customer?.Name,
          customerPhone: state.customer?.Mobile ?? undefined,
          SubTotal: totals.subTotal,
          Dis: state.discountPercent,
          DisVal: state.discountValue,
          GrandTotal: totals.grandTotal,
          PayCash: payCash,
          PayVisa: payVisa,
          PaymentMethodID: mainPayment.paymentMethodId,
          items: (() => {
            const anchors = state.items.filter((i) => i.packageMeta?.role === 'anchor');
            if (!anchors.length) {
              return state.items.map((i) => ({
                ProName: i.ProName,
                EmpName: i.EmpName,
                SPrice: i.SPrice,
                Qty: i.Qty,
                SPriceAfterDis: i.SPriceAfterDis,
                Dis: i.Dis,
                DisVal: i.DisVal,
                SValue: i.SPrice * i.Qty,
              }));
            }
            const printRows: Array<{
              ProName: string;
              EmpName: string;
              SPrice: number;
              Qty: number;
              SPriceAfterDis: number;
              Dis: number;
              DisVal: number;
              SValue: number;
            }> = [];
            const seen = new Set<string>();
            for (const item of state.items) {
              const meta = item.packageMeta;
              if (!meta) {
                printRows.push({
                  ProName: item.ProName,
                  EmpName: item.EmpName,
                  SPrice: item.SPrice,
                  Qty: item.Qty,
                  SPriceAfterDis: item.SPriceAfterDis,
                  Dis: item.Dis,
                  DisVal: item.DisVal,
                  SValue: item.SPrice * item.Qty,
                });
                continue;
              }
              if (meta.role === 'included') continue;
              if (meta.role === 'anchor') {
                if (seen.has(meta.groupKey)) continue;
                seen.add(meta.groupKey);
                printRows.push({
                  ProName: `${meta.packageNameAr || meta.packageName} (${meta.includedCount} خدمات)`,
                  EmpName: item.EmpName,
                  SPrice: item.SPrice,
                  Qty: item.Qty,
                  SPriceAfterDis: item.SPriceAfterDis,
                  Dis: item.Dis,
                  DisVal: item.DisVal,
                  SValue: item.SPrice * item.Qty,
                });
                continue;
              }
              printRows.push({
                ProName: item.ProName,
                EmpName: item.EmpName,
                SPrice: item.SPrice,
                Qty: item.Qty,
                SPriceAfterDis: item.SPriceAfterDis,
                Dis: item.Dis,
                DisVal: item.DisVal,
                SValue: item.SPrice * item.Qty,
              });
            }
            return printRows;
          })(),
        };
        await printReceiptWithFallback(
          printData,
          () => setPrintOpen(true),
          addToast,
        );
      }
      console.log('[POS SAVE] SUCCESS', { requestId });
    } catch {
      setSaveError(POS_SALE_IDEMPOTENCY_UI_ENABLED&&editingSaleId===null?'نتيجة الحفظ غير مؤكدة. أعد المحاولة بنفس الفاتورة ولا تبدأ فاتورة جديدة قبل مراجعة السجل.':'خطأ في الاتصال بالخادم');
      console.error('[POS SAVE] ERROR', { requestId });
    } finally {
      saveLockRef.current = false;
      setSaving(false);
      console.log('[POS SAVE] END', { requestId });
    }
  }, [state, totals, reset, addToast, paymentMethods, editingSaleId, replacementCorrectionEventId, versionedReissue, saveLockRef, ensureShiftWrite, loadRetailProducts, decemberQuote, decemberProposal, decemberKey, decemberBusy, decemberMember, permanentReferral, referralStale, activeHandoffId, cutClubStagingEnabled, cutClubVoucherCode, cutClubApplied, cutClubBusy,schoolApplied,cutPassChosen,storeOrder,visitProducts,productSellerRequired,productSellerEmpId,productReleaseState,productOnly]);

  // ───────────────── Keyboard shortcuts ─────────────────
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'F9') {
        e.preventDefault();
        if (saveLockRef.current) {
          console.warn('[POS SAVE] F9 ignored — save already running');
          return;
        }
        handleSave(false, 'F9');
      }
      if (e.key === '+' || (e.key === '=' && e.shiftKey)) {
        e.preventDefault();
        if (saveLockRef.current) {
          console.warn('[POS SAVE] keyboard-+ ignored — save already running');
          return;
        }
        handleSave(false, 'keyboard-plus');
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleSave, saveLockRef]);

  // ───────────────── New sale handler ─────────────────
  const handleNewSale = useCallback(() => {
    if(saveLockRef.current)return;
    if(POS_SALE_IDEMPOTENCY_UI_ENABLED&&(saleRequestIdRef.current||hasUnresolvedSaleRequest())){
      if(!window.confirm('فيه طلب حفظ لم يتأكد. راجع سجل الفواتير والتحصيل أولًا. هل تأكدت من النتيجة وتريد بدء فاتورة جديدة؟'))return;
      saleRequestIdRef.current=null;clearPendingSaleRequestId();
    }
    // Reset everything including barber selection and edit mode
    reset();
    if(schoolApplied)releaseSchoolHold(schoolApplied);
    setSchoolApplied(null);
    setCutClubVoucherCode('');
    setPermanentReferral(null);setDecemberQuote(null);setDecemberProposal(null);setDecemberError(null);setDecemberMember(null);
    setActiveHandoffId(null);
    setHandoffBanner(null);
    setEditingSaleId(null); setVersionedReissue(null); setReplacementCorrectionEventId(null); setReplacementOriginalInvoiceId(null);
    setSplitPaymentActive(false);
    setSaveError('');
  }, [reset, setSplitPaymentActive, schoolApplied, releaseSchoolHold]);

  const findStaffById = useCallback((empId: number) => {
    return barbers.find(b => b.EmpID === empId)
      ?? otherEmployees.find(b => b.EmpID === empId)
      ?? null;
  }, [barbers, otherEmployees]);

  // ───────────────── Auto-fill from last sale ─────────────────
  const handleAutoFill = useCallback((data: LastSaleAutoFill) => {
    // 1. Select barber (dominant barber from last sale)
    if (data.barberEmpID) {
      const barber = findStaffById(data.barberEmpID);
      if (barber) setBarber(barber);
    }

    // 2. Clear existing items then add each service from last sale
    clearItems();
    data.services.forEach(svc => {
      const emp = findStaffById(svc.empID);
      addItem({
        id: `${svc.proID}-${svc.empID}-${Date.now()}-${Math.random()}`,
        ProID: svc.proID,
        ProName: svc.proName,
        EmpID: svc.empID,
        EmpName: emp?.EmpName ?? svc.empName,
        SPrice: svc.sPrice,
        Bonus: svc.bonus,
        Qty: 1,
        Dis: 0,
        DisVal: 0,
        SPriceAfterDis: svc.sPrice,
      });
    });

    // 3. Select payment method
    if (data.paymentMethodId) {
      setPaymentMethod(data.paymentMethodId);
    }
  }, [findStaffById, setBarber, clearItems, addItem, setPaymentMethod]);

  // ───────────────── Edit sale functionality ─────────────────
  const handleEditSale = useCallback(async (saleId: number, replacementId?:string, reissue=false) => {
    try {
      const response = await fetch(replacementId ? `/api/sales/corrections/${encodeURIComponent(replacementId)}/reentry` : reissue ? `/api/sales/${saleId}/versioned-reissue` : `/api/sales/${saleId}`);
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'فشل تحميل بيانات الفاتورة');
      }

      if(reissue && (typeof data.revisionToken!=='string'||!Number.isSafeInteger(data.revisionAfter))) throw new Error('تعذر إثبات نسخة الفاتورة');
      // 1. Set customer if exists
      if (data.ClientID && data.customerName) {
        const customer: Customer = {
          ClientID: data.ClientID,
          Name: data.customerName,
          Mobile: data.customerPhone || '',
          BirthDate: null,
          Address: '',
          RegisterDate: new Date().toISOString(),
          Notes: '',
          CameFrom: null,
          CameFromDetails: null,
          ReferralCode: null,
        };
        setCustomer(customer);
      }

      if((replacementId||reissue)&&!data.ClientID)setCustomer(null);

      // 2. Load header discount into editable invoice discount fields
      const headerDis = Number(data.Dis || 0);
      const headerDisVal = Number(data.DisVal || 0);

      // 3. Clear existing items and add services from the sale
      clearItems();
      if (data.items && Array.isArray(data.items)) {
        data.items.forEach((item: any) => {
          const emp = findStaffById(item.EmpID);
          addItem({
            id: `${item.ProID}-${item.EmpID}-${Date.now()}-${Math.random()}`,
            ProID: item.ProID,
            ProName: item.ProName || 'خدمة',
            EmpID: item.EmpID,
            EmpName: emp?.EmpName || item.EmpName || 'موظف',
            SPrice: item.SPrice || 0,
            Bonus: item.Bonus || 0,
            Qty: item.Qty || 1,
            Dis: item.Dis || 0,
            DisVal: item.DisVal || 0,
            SPriceAfterDis: item.SPriceAfterDis || item.SPrice || 0,
          });
        });
      }

      if (headerDisVal > 0) {
        setDiscountValue(headerDisVal);
      } else if (headerDis > 0) {
        setDiscountPercent(headerDis);
      } else {
        setDiscountValue(0);
      }

      // 4. Set payment method and allocations
      if (data.PaymentMethodID) {
        setPaymentMethod(data.PaymentMethodID);

        // Set payment allocations based on actual payment data
        const newAllocations = paymentMethods.map(m => {
          let amount = 0;
          if(reissue && Array.isArray(data.paymentAllocations)) amount=Number(data.paymentAllocations.find((a:any)=>Number(a.PaymentMethodID)===m.ID)?.PayValue??0);
          else if (m.ID === data.PaymentMethodID) {
            // Use actual payment amounts if available
            if (data.PayCash && data.PayCash > 0 && m.Name?.toLowerCase().includes('كاش')) {
              amount = data.PayCash;
            } else if (data.PayVisa && data.PayVisa > 0 && (m.Name?.toLowerCase().includes('فيزا') || m.Name?.toLowerCase().includes('كارت'))) {
              amount = data.PayVisa;
            } else {
              amount = data.GrandTotal;
            }
          }
          return {
            paymentMethodId: m.ID,
            amount: amount
          };
        });
        setPaymentAllocations(newAllocations);
      }

      // 5. Set editing mode
      setVersionedReissue(reissue?{requestId:crypto.randomUUID(),token:data.revisionToken,revisionAfter:data.revisionAfter}:null);
      setEditingSaleId(replacementId?null:saleId);
      setReplacementCorrectionEventId(replacementId??null);
      setReplacementOriginalInvoiceId(replacementId?Number(data.originalInvoiceId):null);

      // 6. Show success message
      addToast('info', replacementId?'تم تحميل الفاتورة الأصلية لإعادة تسجيلها كفاتورة جديدة؛ أكد التحصيل الفعلي قبل الحفظ':reissue?'نسخة جديدة من نفس الفاتورة والتحصيل؛ لا ترد أو تحصل المال مرة أخرى':'تم تحميل بيانات الفاتورة للتعديل');

    } catch (e: any) {
      addToast('error', e.message || 'فشل تحميل بيانات الفاتورة');
    }
  }, [findStaffById, setCustomer, clearItems, addItem, setDiscountPercent, setDiscountValue, setPaymentMethod, setPaymentAllocations, paymentMethods, addToast]);

  useEffect(()=>{
    if(replacementHydrated.current||paymentMethods.length===0)return;
    const id=new URLSearchParams(window.location.search).get('replacementCorrectionEventId');
    if(!id)return;
    replacementHydrated.current=true;
    void handleEditSale(0,id);
  },[paymentMethods.length,handleEditSale]);

  const handlePaymentMethodSelect = useCallback((id: number) => {
    setPaymentMethod(id);
    const newAllocations = paymentMethods.map((m) => ({
      paymentMethodId: m.ID,
      amount: m.ID === id ? totals.grandTotal : 0,
    }));
    setPaymentAllocations(newAllocations);
  }, [paymentMethods, totals.grandTotal, setPaymentMethod, setPaymentAllocations]);

  const handleQuickAction = useCallback(async (actionId: QuickActionId) => {
    const needsShiftWrite = actionId === 'payment-transfer'
      || actionId === 'quick-expense'
      || actionId === 'quick-income'
      || actionId === 'tips';
    if (needsShiftWrite && !(await ensureShiftWrite())) return;

    switch (actionId) {
      case 'payment-transfer':
        setIsPaymentTransferOpen(true);
        break;
      case 'quick-expense':
        setIsQuickExpenseOpen(true);
        break;
      case 'quick-income':
        setIsQuickIncomeOpen(true);
        break;
      case 'tips':
        setIsTipsOpen(true);
        break;
      case 'quick-whatsapp':
        setIsQuickWhatsAppOpen(true);
        break;
      case 'recent-invoices':
        setIsRecentInvoicesOpen(true);
        break;
    }
  }, [ensureShiftWrite]);

  const groupSwitchBlock=decemberGroupSwitchBlock({items:state.items.length,discountPercent:state.discountPercent,discountValue:state.discountValue,editing:editingSaleId!==null,handoff:activeHandoffId!==null||claimingHandoffId!==null,busy:saving||decemberBusy||quickAddOpen||!!completeCustomer,claim:!!cutClubVoucherCode||!!permanentReferral||!!decemberQuote||!!(decemberProposal?.key===decemberKey),notes:state.notes});
  const openDecemberMember=(target:DecemberGroupTarget)=>{
    if(target.groupCode!==decemberGroup?.code){addToast('error','اتغيرت الشلة. افتح العميل من القائمة الحالية.');return;}
    if(groupSwitchBlock||saveLockRef.current){addToast('error',groupSwitchBlock??'انتظر انتهاء الحفظ.');return;}
    if(target.customer){
      setDecemberMember({clientId:target.customer.ClientID,code:target.registrationCode});
      setCustomer(target.customer);
      setDecemberError(null);setDecemberProposal(null);setSaveError('');
    }else if(target.prefill){
      setDecemberNewCustomer({code:target.registrationCode,...target.prefill});
      setQuickAddPrefill(target.prefill.phone);setQuickAddOpen(true);
    }else addToast('error','تعذر تحديد العميل. راجع الإدارة.');
  };
  const clearSchool=(keepLine=false)=>{
    if(!schoolApplied)return;
    const a=schoolApplied;
    setSchoolApplied(null);
    releaseSchoolHold(a);
    const line=baseState.items.find(i=>i.id===a.lineId);
    if(!keepLine&&line&&Math.round(line.DisVal)===a.amount){
      const t=computeServiceLineTotals({sPrice:line.SPrice,qty:line.Qty,discountValue:0,discountPercent:0});
      updateItem(line.id,{Dis:t.discountPercent,DisVal:t.discountValue,SPriceAfterDis:t.netAmount});
    }
  };
  const applySchool=(a:PosSchoolApplied)=>{
    const clientId=baseState.customer?.ClientID;
    const line=baseState.items.find(i=>i.id===a.lineId);
    if(!clientId||!line||saveLockRef.current||line.Dis!==0||line.DisVal!==0||line.SPrice!==a.listPrice||line.Qty!==1){
      if(clientId)releaseSchoolHold({useId:a.useId,clientId});
      return;
    }
    const t=computeServiceLineTotals({sPrice:line.SPrice,qty:line.Qty,discountValue:a.amount,discountPercent:a.percent});
    updateItem(line.id,{Dis:t.discountPercent,DisVal:t.discountValue,SPriceAfterDis:t.netAmount});
    setSchoolApplied({...a,clientId});
  };
  const invoicePanelProps = {
    state,
    totals,
    barbers,
    paymentMethods,
    splitPaymentActive,
    setSplitPaymentActive,
    saveError,
    saving,
    onRemove: removeItem,
    onRemoveMany: removeItems,
    onUpdateItem: (id:string,patch:Partial<CartItem>)=>{if(!cutClubApplied)updateItem(id,patch);},
    onDiscountPercentChange: setDiscountPercent,
    onDiscountValueChange: setDiscountValue,
    onPaymentMethodSelect: handlePaymentMethodSelect,
    onPaymentAllocationsChange: setPaymentAllocations,
    onSave: handleSave,
    stagingRewardVoucher:cutClubStagingEnabled&&state.customer&&editingSaleId===null ? {
      value:cutClubVoucherCode,
      applied:cutClubApplied,busy:cutClubBusy,canPreview:cutClubCanPreview,
      error:cutClubError?.key===cutClubKey?cutClubError.message:undefined,
      onPreview:()=>void previewCutClub(),
      disabled:saving||!!permanentReferral||!!decemberQuote||!!decemberProposal||!!decemberMember||decemberBusy,
      onChange:(value:string)=>{
        if(saveLockRef.current||permanentReferral||decemberQuote||decemberProposal||decemberMember||decemberBusy)return;
        cancelCutClubPreview();setCutClubVoucherCode(value.toUpperCase().trim());setSaveError('');
      },
    }:undefined,
    school: editingSaleId===null&&!versionedReissue ? {
      clientId:state.customer?.ClientID??null,
      items:baseState.items,
      applied:schoolApplied&&schoolApplied.clientId===state.customer?.ClientID?schoolApplied:null,
      blockReason:permanentReferral?'فيه خصم إحالة على الفاتورة، وخصم المدرسة مش بيتجمع معاه.'
        :cutClubVoucherCode?'فيه قسيمة CUT CLUB على الفاتورة.'
        :(decemberQuote||decemberProposal||decemberMember)?'فيه عرض ديسمبر على الفاتورة.'
        :(state.discountPercent!==0||state.discountValue!==0)?'شيل خصم الفاتورة الأول.'
        :null,
      onApplied:applySchool,
      onClear:()=>clearSchool(false),
    } : undefined,
    permanentReferral: (POS_REFERRALS_UI_ENABLED||DYNAMIC_REFERRAL_READ_UI_ENABLED||STAGING_VOUCHER_PILOT_UI_ENABLED) ? {
      active:!!permanentReferral,stale:referralStale,canApply:!DYNAMIC_REFERRAL_READ_UI_ENABLED&&referralCanApply,blockReason:referralBlockReason,
      findReferrer:true,suggestedCode:state.customer?.ReferralCode??null,
      code:permanentReferral&&'code' in permanentReferral?permanentReferral.code:null,
      voucherId:permanentReferral&&'voucherId' in permanentReferral?permanentReferral.voucherId:null,
      percent:permanentReferral?.percent,
      creditMinor:permanentReferral&&'creditMinor' in permanentReferral?permanentReferral.creditMinor:undefined,
      unified:(DYNAMIC_REFERRAL_UI_ENABLED||DYNAMIC_REFERRAL_READ_UI_ENABLED||STAGING_VOUCHER_PILOT_UI_ENABLED)?{
        readOnly:DYNAMIC_REFERRAL_READ_UI_ENABLED,
        stagingPilot:STAGING_VOUCHER_PILOT_UI_ENABLED,
        subtotalMinor:Math.round(totals.subTotal*100),
        onVoucher:(v:UnifiedPosVoucher,clientId:number)=>{
          if((!DYNAMIC_REFERRAL_UI_ENABLED&&!STAGING_VOUCHER_PILOT_UI_ENABLED)||!referralCanApply||saveLockRef.current||clientId!==state.customer?.ClientID||decemberKeyRef.current!==decemberKey||!v.redemptionEnabled||(STAGING_VOUCHER_PILOT_UI_ENABLED&&v.source!=='PROGRAM'))return;
          const draft=createVoucherDraft(decemberKey,totals.subTotal,v);if(!draft)return;
          setPermanentReferral(draft);setDiscountPercent(draft.percent);setVouchersOpen(false);
        },
        onCredit:(minor:number,clientId:number)=>{
          if(!DYNAMIC_REFERRAL_UI_ENABLED||!referralCanApply||saveLockRef.current||clientId!==state.customer?.ClientID||decemberKeyRef.current!==decemberKey||
            !Number.isSafeInteger(minor)||minor<1||minor>=Math.round(totals.subTotal*100))return;
          const draft=createCreditDraft(decemberKey,totals.subTotal,minor);if(!draft)return;
          setPermanentReferral(draft);setDiscountValue(minor/100);setVouchersOpen(false);
        },
      }:undefined,
      dynamic:(DYNAMIC_REFERRAL_UI_ENABLED||DYNAMIC_REFERRAL_READ_UI_ENABLED||STAGING_VOUCHER_PILOT_UI_ENABLED)?{
        readOnly:DYNAMIC_REFERRAL_READ_UI_ENABLED,
        stagingPilot:STAGING_VOUCHER_PILOT_UI_ENABLED,
        key:decemberKey,items:state.items.map(i=>({proId:i.ProID,sPrice:i.SPrice,qty:i.Qty,bonus:i.Bonus})),
        onApply:(code:string,clientId:number,quote:DynamicReferralFinancialQuote)=>{
          if((!DYNAMIC_REFERRAL_UI_ENABLED&&!STAGING_VOUCHER_PILOT_UI_ENABLED)||!referralCanApply||saveLockRef.current||clientId!==state.customer?.ClientID||decemberKeyRef.current!==decemberKey||(STAGING_VOUCHER_PILOT_UI_ENABLED&&!['VOUCHER_BPS','CREDIT_MINOR','COINS'].includes(quote.unit)))return;
          const draft=createCampaignDraft(decemberKey,totals.subTotal,code,quote);if(!draft)return;
          setPermanentReferral(draft);setDiscountPercent(draft.percent);setVouchersOpen(false);
        },
      }:undefined,
      walletEnabled:STAGING_VOUCHER_PILOT_UI_ENABLED||DYNAMIC_REFERRAL_READ_UI_ENABLED||process.env.NEXT_PUBLIC_POS_REFERRAL_WALLET_ENABLED==='true',
      onCode:(code:string,clientId:number)=>{if(!referralCanApply||saveLockRef.current||clientId!==state.customer?.ClientID)return;setPermanentReferral({key:decemberKey,percent:50,code});setDiscountPercent(50);setVouchersOpen(false);},
      onVoucher:(voucherId:number,clientId:number)=>{if(!referralCanApply||saveLockRef.current||clientId!==state.customer?.ClientID||!Number.isSafeInteger(voucherId)||voucherId<=0)return;setPermanentReferral({key:decemberKey,percent:20,voucherId});setDiscountPercent(20);setVouchersOpen(false);},
      onClear:clearPermanentReferral,
    }:undefined,
    decemberSaleVersion,
    decemberGroup:{selection:decemberGroup,onSelection:setDecemberGroup,switchBlock:groupSwitchBlock,onTarget:openDecemberMember,onSkipMember:()=>{if(!saving&&!decemberBusy&&!decemberQuote&&!saveLockRef.current){setDecemberMember(null);setDecemberProposal(null);setDecemberError(null);setSaveError('');}},registrationCode:decemberMember?.clientId===state.customer?.ClientID?decemberMember?.code:undefined},
    decemberCheckout: (process.env.NEXT_PUBLIC_DECEMBER_EXAM_STAGING_CHECKOUT_ENABLED==='true'||process.env.NEXT_PUBLIC_DECEMBER_EXAM_PRODUCTION_CHECKOUT_ENABLED==='true') && (editingSaleId===null||decemberQuote) ? {
      active: !!decemberQuote, busy: decemberBusy, canApply: !cutClubVoucherCode && !permanentReferral && !schoolApplied && !!state.customer && state.items.length>0 && !state.items.some(i=>i.packageMeta) && state.discountPercent===0 && state.discountValue===0 && !saving,
      stale:!!decemberQuote&&(decemberQuote.key!==decemberKey||state.discountPercent!==decemberQuote.percent||Math.round(totals.headerDiscountValue*100)!==decemberQuote.discountMinor),
      error:decemberError?.key===decemberKey?decemberError.message:undefined,
      offer: decemberQuote??(decemberProposal?.key===decemberKey?decemberProposal:undefined),
      onApply: ()=>void applyDecember(), onClear: clearDecember, onConfirm:confirmDecember,
    } : undefined,
  };

  const invoiceLabel = versionedReissue ? `إعادة إصدار #${editingSaleId} · نسخة ${versionedReissue.revisionAfter}` : replacementOriginalInvoiceId ? `إعادة تسجيل #${replacementOriginalInvoiceId}` : editingSaleId
    ? `تعديل #${editingSaleId}`
    : state.items.length > 0
      ? `مسودة — ${state.items.length} خدمات`
      : 'فاتورة جديدة';

  const catalogArea = (
    <>
      <ProductSellerSelect available={productReleaseState==='ready'&&editingSaleId===null}
        productOnly={productOnly} loading={catalogLoading||otherEmployeesLoading}
        disabled={saving||!POS_SALE_IDEMPOTENCY_UI_ENABLED||Boolean(saleRequestIdRef.current)||hasUnresolvedSaleRequest()}
        employees={sellerOptions} value={productSellerEmpId}
        onChange={employeeId=>setProductSeller(employeeId!==null&&viewBranch?.branchId?{branchId:viewBranch.branchId,employeeId}:null)}/>
      <div className="flex items-center gap-1 rounded-lg border border-border bg-muted p-1" dir="rtl" role="tablist" aria-label="الكتالوج" data-drvo-tour="pos-catalog">
        {([
          { key: 'services', label: 'الخدمات' },
          { key: 'packages', label: 'الباقات' },
          { key: 'products', label: 'منتجات' },
        ] as const).map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={catalogTab === tab.key}
            data-testid={`pos-catalog-tab-${tab.key}`}
            onClick={() => setCatalogTab(tab.key)}
            className={cn(
              'flex-1 h-9 rounded-md px-3 text-sm font-bold transition-colors',
              catalogTab === tab.key
                ? 'bg-card text-brand-deep shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className={cn(catalogTab !== 'services' && 'hidden')}>
        <ServiceCatalog
          loading={catalogLoading}
          services={services}
          selectedBarber={state.barber}
          onAddItem={addItemWithHomeVisitExclusivity}
        />
      </div>
      <div className={cn(catalogTab !== 'packages' && 'hidden')}>
        <PackagesSection
          selectedBarber={state.barber}
          barbers={barbers}
          onSelectBarber={setBarber}
          cartItems={state.items}
          onAddPackageItems={addPackageItems}
          onToast={addToast}
          hydratePackageId={hydratePackageId}
          hydrateAddonProIds={hydrateAddonProIds}
        />
      </div>
      <div className={cn(catalogTab !== 'products' && 'hidden')}>
        <ProductCatalog
          products={retailProducts}
          loading={retailProductsLoading}
          onAddItem={addRetailProductItem}
          onToast={addToast}
        />
      </div>
    </>
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <TeamAttendanceWidget
        team={teamAttendance}
        date={attendanceDate}
        loading={attendanceLoading}
        error={attendanceError}
        onRefresh={refreshAttendance}
      />

      {handoffRepair ? (
        <div role="alert" className="mx-3 my-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/25 bg-warning-soft p-3 text-sm text-warning" dir="rtl">
          <span>
            الفاتورة #{handoffRepair.invId} محفوظة ومدفوعة، لكن ربطها بالحجز لسه غير مؤكد.
            <strong className="ms-1">ممنوع تعمل فاتورة تانية لنفس الطلب.</strong>
          </span>
          <button
            type="button"
            disabled={handoffRepairing}
            onClick={() => void repairPaidHandoff()}
            className="min-h-11 rounded-lg bg-warning px-3 font-bold text-warning-foreground disabled:opacity-50"
          >
            {handoffRepairing ? 'جاري التحقق…' : 'إصلاح الربط بالفاتورة الموجودة'}
          </button>
        </div>
      ) : null}

      <BookingQueueSheet
        open={bookingSheetOpen}
        onOpenChange={setBookingSheetOpen}
        queue={bookingQueue}
        onOpen={handleOpenBooking}
        openingId={openingBookingId}
        activeBookingId={activeHandoffId ? queueBookingId : null}
      />

      {/* ═══════ MOBILE LAYOUT (< md) ═══════ */}
      <div className="pos-mobile-workspace flex min-h-0 flex-1 flex-col md:hidden">
        <MobilePosHeader
          invoiceLabel={invoiceLabel}
          shiftId={shift?.ID ?? null}
          shiftName={shift?.ShiftName ?? null}
          onNewSale={handleNewSale}
          onOpenRecentSales={() => setIsRecentInvoicesOpen(true)}
        />

        <div className="sticky top-0 z-30 shrink-0 border-b border-border bg-card px-3 py-2">
          <div className="mb-2 flex flex-wrap justify-end gap-2">
            <BookingQueueButton queue={bookingQueue} onClick={openBookingSheet} />
            <AddonTransferInbox enabled={Boolean(shift?.ID)} />
            <BarberHandoffInbox
              enabled={Boolean(shift?.ID)}
              onClaim={handleClaimHandoff}
              claimingId={claimingHandoffId}
            />
          </div>
          <CustomerSearch
            selected={state.customer}
            onSelect={(c: Customer | null) => setCustomer(c)}
            onQuickAdd={(prefill) => { setQuickAddPrefill(prefill); setQuickAddOpen(true); }}
            onCompleteData={(c) => { setCompleteCustomerMode('complete'); setCompleteCustomer(c); }}
            onEditCustomer={(c) => { setCompleteCustomerMode('edit'); setCompleteCustomer(c); }}
            updatedCustomer={lastUpdatedCustomer}
          />
          {handoffBanner ? (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-xs font-semibold text-warning">
              <span>{handoffBanner}</span>
              <button type="button" className="underline" onClick={clearHandoffLoad}>
                إلغاء التحميل
              </button>
            </div>
          ) : null}
          {state.customer && !permanentReferral && !vouchersOpen && (
            <button
              type="button"
              onClick={() => setVouchersOpen(true)}
              className="mt-2 flex min-h-11 w-full items-center justify-between rounded-lg border border-warning/20 bg-warning/10 px-3 py-2 text-sm font-medium text-warning transition-colors hover:bg-warning/15"
            >
              <span>مكافآت النقاط</span>
              <span className="rounded-md bg-warning/20 px-1.5 py-0.5 text-xs">عرض</span>
            </button>
          )}
          {state.customer && editingSaleId === null && (
            <CutPassPanel clientId={state.customer.ClientID} chosen={cutPassChosen} onUse={applyCutPassUnit} onUndo={undoCutPassUnit} onAddCard={addCutPassCard} refreshKey={cutPassRefresh} />
          )}
          {editingSaleId === null && (
            <StoreOrdersPanel loadedOrderId={storeOrder?.orderId ?? null} onLoad={loadStoreOrder} onClear={clearStoreOrder} refreshKey={storeOrderRefresh} />
          )}
          {state.customer && editingSaleId === null && (
            <VisitProductsPanel clientId={state.customer.ClientID} products={retailProducts}
              chosen={visitProducts.clientId === state.customer.ClientID ? visitProducts.proIds : []}
              tip={visitProducts.clientId === state.customer.ClientID ? visitProducts.tip : ''}
              onChange={(proIds, tip) => setVisitProducts({ clientId: state.customer?.ClientID ?? null, proIds, tip })}
              refreshKey={storeOrderRefresh} />
          )}
        </div>

        <div data-scroll-restore="pos-main" className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-3 pb-4 pt-3 scrollbar-luxury-v">
          <QuickActionsBar onAction={handleQuickAction} />
          <BarberCarousel
            loading={catalogLoading}
            barbers={barbers}
            otherEmployees={otherEmployees}
            otherEmployeesLoading={otherEmployeesLoading}
            selected={state.barber}
            onSelect={setBarber}
            attendanceByEmpId={attendanceMap}
          />
          <Separator className="bg-border" />
          {catalogArea}
        </div>

        <MobileInvoiceBar
          itemCount={state.items.length}
          grandTotal={totals.grandTotal}
          onOpen={() => setInvoiceSheetOpen(true)}
        />

        <MobileInvoiceSheet
          open={invoiceSheetOpen}
          onClose={() => setInvoiceSheetOpen(false)}
          {...invoicePanelProps}
        />
      </div>

      {/* ═══════ DESKTOP / TABLET LAYOUT (≥ md) ═══════ */}
      <div className="relative hidden min-h-0 flex-1 flex-col overflow-y-auto md:flex xl:flex-row xl:overflow-hidden">
        {/* ═══════ RIGHT PANEL: Customer + History ═══════ */}
        <aside aria-label="العميل" className="order-1 flex w-full shrink-0 flex-col gap-3 border-b border-border bg-card p-3 scrollbar-luxury-v xl:w-64 xl:overflow-y-auto xl:border-b-0 xl:border-e 2xl:w-80">
          <div className="flex flex-wrap justify-end gap-2">
            <BookingQueueButton queue={bookingQueue} onClick={openBookingSheet} />
            <AddonTransferInbox enabled={Boolean(shift?.ID)} />
            <BarberHandoffInbox
              enabled={Boolean(shift?.ID)}
              onClaim={handleClaimHandoff}
              claimingId={claimingHandoffId}
            />
          </div>
          <CustomerSearch
            selected={state.customer}
            onSelect={(c: Customer | null) => setCustomer(c)}
            onQuickAdd={(prefill) => { setQuickAddPrefill(prefill); setQuickAddOpen(true); }}
            onCompleteData={(c) => { setCompleteCustomerMode('complete'); setCompleteCustomer(c); }}
            onEditCustomer={(c) => { setCompleteCustomerMode('edit'); setCompleteCustomer(c); }}
            updatedCustomer={lastUpdatedCustomer}
          />
          {handoffBanner ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-warning/25 bg-warning-soft px-3 py-2 text-xs font-semibold text-warning">
              <span>{handoffBanner}</span>
              <button type="button" className="underline" onClick={clearHandoffLoad}>
                إلغاء التحميل
              </button>
            </div>
          ) : null}

          {/* Vouchers button — shown when customer is selected and modal is closed */}
          {state.customer && !permanentReferral && !vouchersOpen && (
            <button
              onClick={() => setVouchersOpen(true)}
              className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-warning/10 border border-warning/20 hover:bg-warning/15 transition-colors text-sm text-warning font-medium"
            >
              <span>مكافآت النقاط</span>
              <span className="text-xs bg-warning/20 px-1.5 py-0.5 rounded-md">عرض</span>
            </button>
          )}
          {state.customer && editingSaleId === null && (
            <CutPassPanel clientId={state.customer.ClientID} chosen={cutPassChosen} onUse={applyCutPassUnit} onUndo={undoCutPassUnit} onAddCard={addCutPassCard} refreshKey={cutPassRefresh} />
          )}
          {editingSaleId === null && (
            <StoreOrdersPanel loadedOrderId={storeOrder?.orderId ?? null} onLoad={loadStoreOrder} onClear={clearStoreOrder} refreshKey={storeOrderRefresh} />
          )}
          {state.customer && editingSaleId === null && (
            <VisitProductsPanel clientId={state.customer.ClientID} products={retailProducts}
              chosen={visitProducts.clientId === state.customer.ClientID ? visitProducts.proIds : []}
              tip={visitProducts.clientId === state.customer.ClientID ? visitProducts.tip : ''}
              onChange={(proIds, tip) => setVisitProducts({ clientId: state.customer?.ClientID ?? null, proIds, tip })}
              refreshKey={storeOrderRefresh} />
          )}

          {/* Customer History Panel - Auto-loads when customer selected */}
          {state.customer && (
            <>
              <Separator />
              <CustomerHistoryPanel
                customerID={state.customer.ClientID}
                onAutoFill={handleAutoFill}
              />
            </>
          )}

          {/* Declutter (Worker E): keyboard hints live once, in PosInvoicePanel. */}
        </aside>

        {/* ═══════ CENTER PANEL: Barbers + Services ═══════ */}
        <section aria-label="الحلاق والخدمات" className="order-2 min-h-[40vh] min-w-0 shrink-0 space-y-3 bg-background p-3 scrollbar-luxury-v xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:space-y-4 xl:p-4">
          <QuickActionsBar onAction={handleQuickAction} />
          <BarberCarousel
            loading={catalogLoading}
            barbers={barbers}
            otherEmployees={otherEmployees}
            otherEmployeesLoading={otherEmployeesLoading}
            selected={state.barber}
            onSelect={setBarber}
            attendanceByEmpId={attendanceMap}
          />
          <Separator className="bg-border" />
          {catalogArea}
        </section>

        {/* ═══════ LEFT PANEL: Cart + Summary + Payment + Save ═══════ */}
        <aside data-drvo-tour="pos-invoice" aria-label="الفاتورة" className="order-3 flex w-full shrink-0 flex-col gap-3 border-t border-border bg-card p-3 scrollbar-luxury-v xl:w-80 xl:overflow-y-auto xl:border-s xl:border-t-0 2xl:w-[22rem]">
          <PosInvoicePanel {...invoicePanelProps} />
          <div className="sticky bottom-0 z-10 mt-auto shrink-0 border-t border-border bg-card py-3">
            <PosInvoiceSaveActions
              saving={saving}
              disabled={state.items.length === 0||!!cutClubVoucherCode&&(!cutClubApplied||cutClubBusy)}
              hint={state.items.length===0?(state.barber?'دوس على الخدمة عشان تتضاف للفاتورة':'اختار الحلاق والخدمة'):cutClubVoucherCode&&!cutClubApplied?'طبّق قسيمة CUT CLUB أو امسحها الأول':null}
              onSave={handleSave}
            />
          </div>
        </aside>
      </div>

      {/* ═══════ Modals ═══════ */}
      <QuickCustomerModal
        open={quickAddOpen}
        onClose={() => {setQuickAddOpen(false);setDecemberNewCustomer(null);}}
        onCreated={(c) => { if(decemberNewCustomer)setDecemberMember({clientId:c.ClientID,code:decemberNewCustomer.code});setCustomer(c);setQuickAddOpen(false);setDecemberNewCustomer(null); }}
        initialQuery={quickAddPrefill}
        initialName={decemberNewCustomer?.name}
        decemberRegistrationCode={decemberNewCustomer?.code}
      />
      {completeCustomer && (
        <CompleteCustomerModal
          customer={completeCustomer}
          mode={completeCustomerMode}
          onClose={handleCloseCompleteModal}
          onUpdated={handleCompleteCustomerUpdated}
        />
      )}
      <PrintInvoiceModal
        open={printOpen}
        invID={printInvID}
        onClose={() => { setPrintOpen(false); setPrintInvID(null); }}
      />

      {/* ═══════ Client Vouchers Modal ═══════ */}
      {state.customer && (
        <ClientVouchersModal
          clientId={state.customer.ClientID}
          clientName={state.customer.Name}
          open={vouchersOpen}
          onClose={() => setVouchersOpen(false)}
          cartServiceIds={state.items.map((i) => i.ProID)}
          cartLines={state.items}
          onUseVoucher={(inventoryId, itemType, value, nameAr, serviceId) => {
            if (itemType === 'FREE_SERVICE' && serviceId !== null) {
              if (applyFreeServiceLine(serviceId)) addToast('success', `تم تطبيق: ${nameAr} — الخدمة بقت مجانية`);
              else addToast('error', `اتسجل استخدام ${nameAr}، بس الخدمة مش في الفاتورة. ضيفها بخصم 100%`);
              return;
            }
            // Rewards v2: the discount goes on the reward's own service line only.
            if (itemType === 'DISCOUNT_PERCENT' && serviceId !== null && value) {
              if (applyServiceDiscountLine(serviceId, value)) addToast('success', `تم تطبيق: ${nameAr} — خصم ${value}% على الخدمة`);
              else addToast('error', `اتسجل استخدام ${nameAr}، بس مفيش سطر للخدمة من غير خصم. اعمل خصم ${value}% على الخدمة يدوي`);
              return;
            }
            addToast('success', `تم تطبيق: ${nameAr}`);
            if (itemType === 'DISCOUNT_AMOUNT' && value) {
              applyDiscountToLargestLine('value', value);
            } else if (itemType === 'DISCOUNT_PERCENT' && value) {
              applyDiscountToLargestLine('percent', value);
            }
          }}
        />
      )}

      {/* ═══════ Day Rollover Modal ═══════ */}
      <DayRolloverModal
        open={rollover.showModal}
        openDayDate={rollover.openDayDate}
        todayDate={rollover.todayDate}
        openShifts={rollover.openShifts}
        onDismiss={rollover.dismiss}
        onResolved={() => { rollover.resolved(); refreshSession(); }}
        onSkip={rollover.skip}
      />

      {/* ═══════ Close Day Modal ═══════ */}
      <CloseDayModal
        open={closeDayOpen}
        onClose={() => setCloseDayOpen(false)}
        onClosed={() => { setCloseDayOpen(false); refreshSession(); }}
      />

      <PaymentTransferModal
        open={isPaymentTransferOpen}
        onClose={() => setIsPaymentTransferOpen(false)}
        onTransferComplete={() => {
          addToast('success', 'تم تنفيذ التحويل بنجاح');
        }}
      />
      <QuickExpenseModal
        open={isQuickExpenseOpen}
        onClose={() => setIsQuickExpenseOpen(false)}
        onExpenseComplete={(info) => {
          if (info?.advanceWhatsApp) {
            addToast('success', 'تم إضافة المصروف — جاري إرسال إشعار السلفة على واتساب');
          } else if (info?.ledgerDualWrite) {
            addToast('success', 'تم إضافة المصروف وتسجيل السلفة في دفتر الموظف');
          } else {
            addToast('success', 'تم إضافة المصروف بنجاح');
          }
        }}
      />
      <QuickIncomeModal
        open={isQuickIncomeOpen}
        onClose={() => setIsQuickIncomeOpen(false)}
        onIncomeComplete={(info) => {
          if (info?.advanceWhatsApp) {
            addToast('success', 'تم إضافة الإيراد — جاري إرسال إشعار التمويل على واتساب');
          } else if (info?.ledgerDualWrite) {
            addToast('success', 'تم إضافة الإيراد وتسجيل التمويل في دفتر الموظف');
          } else {
            addToast('success', 'تم إضافة الإيراد بنجاح');
          }
        }}
      />
      <TipsModal
        open={isTipsOpen}
        onClose={() => setIsTipsOpen(false)}
        invoiceTotal={totals.grandTotal}
        items={state.items}
        paymentMethods={paymentMethods}
        defaultPaymentMethodId={state.paymentMethodId}
        onTipComplete={(info) => {
          if (info.tipWhatsApp) {
            addToast(
              'success',
              `تم تسجيل تبس ${info.tipAmount.toFixed(2)} ج.م لـ ${info.employeeName} — جاري إرسال إشعار واتساب`,
            );
          } else {
            addToast(
              'success',
              `تم تسجيل تبس ${info.tipAmount.toFixed(2)} ج.م إيداع لـ ${info.employeeName}`,
            );
          }
        }}
      />
      <QuickWhatsAppModal
        open={isQuickWhatsAppOpen}
        onClose={() => setIsQuickWhatsAppOpen(false)}
        defaultPhone={state.customer?.Mobile}
        defaultCustomerName={state.customer?.Name}
        onSent={() => addToast('success', 'تم إرسال رسالة الواتساب')}
      />
      <RecentInvoicesDrawer
        open={isRecentInvoicesOpen}
        onClose={() => setIsRecentInvoicesOpen(false)}
        onEditSale={handleEditSale}
        onReissueSale={saleId=>void handleEditSale(saleId,undefined,true)}
        onDeleteSale={(saleId) => {
          console.log('Delete sale:', saleId);
        }}
        onRefresh={() => {
          console.log('Refresh sales');
        }}
      />

      {/* ═══════ Toast Notifications ═══════ */}
      {/* Cashier assistant launcher. Always rendered; the panel reports its own state. */}
      <CashierAssistantPanel />

      <ToastList toasts={toasts} dismiss={dismissToast} />
    </div>
  );
}
