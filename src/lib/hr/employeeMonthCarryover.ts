import { getMonthDateRange } from '@/lib/reportMonthUtils';

export type CarryoverInput = {
  sourceMonth: string; destinationMonth: string; sourceBalance: number;
  destinationBalance: number; amount: number;
};
export type CarryoverPreview = ReturnType<typeof planEmployeeMonthCarryover>;

const monthPattern=/^(20[2-9]\d|2100)-(0[1-9]|1[0-2])$/;
function cents(n:number) {
  if (!Number.isFinite(n) || Math.abs(n)>9999999999.99) throw new Error('مبلغ غير صالح');
  const value=Math.round(n*100);
  if (Math.abs(n*100-value)>0.0001) throw new Error('المبلغ يجب ألا يتجاوز منزلتين عشريتين');
  return value;
}
export function nextCarryoverMonth(month:string) {
  if (!monthPattern.test(month)) throw new Error('شهر غير صالح');
  const [y,m]=month.split('-').map(Number);
  return m===12 ? (y+1)+'-01' : y+'-'+String(m+1).padStart(2,'0');
}
export function planEmployeeMonthCarryover(input:CarryoverInput) {
  const {sourceMonth,destinationMonth}=input;
  if (!monthPattern.test(sourceMonth)||!monthPattern.test(destinationMonth)||destinationMonth<=sourceMonth) {
    throw new Error('اختر شهر وجهة بعد شهر المصدر');
  }
  const source=cents(input.sourceBalance),destination=cents(input.destinationBalance),amount=cents(input.amount);
  if(source<=0 || amount<=0 || amount>source) throw new Error('مبلغ الترحيل يجب أن يكون أكبر من صفر ولا يتجاوز الرصيد المستحق في المصدر');
  const [y,m]=sourceMonth.split('-').map(Number);
  return {
    sourceMonth,destinationMonth,amount:amount/100,
    sourceDate:getMonthDateRange(y,m).endDate,destinationDate:destinationMonth+'-01',
    sourceBefore:source/100,sourceAfter:(source-amount)/100,
    destinationBefore:destination/100,destinationAfter:(destination+amount)/100,
    totalBefore:(source+destination)/100,totalAfter:(source+destination)/100,
  };
}

/** Shared display classification, independent of salary/bonus and actual cash. */
export const MONTH_CARRYOVER_REF_PREFIX='MonthCarryover:';
export function isEmployeeMonthCarryover(entry:{entryReason:string;refType:string|null}):boolean {
  return entry.entryReason==='settlement' && Boolean(entry.refType?.startsWith(MONTH_CARRYOVER_REF_PREFIX));
}

export type FundingOpeningRow = {
  id: number; empId: number; branchId: number; refType: string;
  payrollMonth: string; entryDate: string; entryDirection: string; entryReason: string;
  amount: number; cashMoveId: number | null; isVoided: boolean;
};
export type EmployeeFundingOpening = {
  status: 'verified' | 'review'; openingEmployeeFunding: number;
  openingProductTargetFunding?:number; productOpeningStatus?:'verified'|'review';
  actualInflow: number; actualOutflow: number; availableInflow: number; availableBalance: number;
};
const carryRefPattern = /^MonthCarryover:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(:reverse)?$/i;

/** Monthly opening under the retained-employee-funding policy.
 * Projection of paired ledger entries, never a cash receipt or profit.
 * Inconsistent evidence fails closed without changing actual cash.
 */
export function projectEmployeeFundingOpening(input: {
  month: string; branchId: number; rows: FundingOpeningRow[];
  actualInflow: number; actualOutflow: number;
}): EmployeeFundingOpening {
  const inflow = cents(input.actualInflow), outflow = cents(input.actualOutflow);
  if (inflow < 0 || outflow < 0) throw new Error('حركات الخزنة غير صالحة');
  const result = (status: EmployeeFundingOpening['status'], opening: number): EmployeeFundingOpening => ({
    status, openingEmployeeFunding: opening / 100,
    actualInflow: inflow / 100, actualOutflow: outflow / 100,
    availableInflow: (inflow + opening) / 100, availableBalance: (inflow + opening - outflow) / 100,
  });
  const review = () => result('review', 0);
  if (!monthPattern.test(input.month) || !Number.isSafeInteger(input.branchId) || input.branchId <= 0 ||
      !Array.isArray(input.rows) || input.rows.length > 2000) return review();
  try {
    const groups = new Map<string, { originals: FundingOpeningRow[]; reversals: FundingOpeningRow[] }>();
    const seen = new Set<number>();
    for (const row of input.rows) {
      const match = carryRefPattern.exec(row.refType);
      if (!match || !Number.isSafeInteger(row.id) || row.id <= 0 || seen.has(row.id) ||
          !Number.isSafeInteger(row.empId) || row.empId <= 0 || row.branchId !== input.branchId ||
          row.cashMoveId !== null || row.isVoided !== false || row.entryReason !== 'settlement' ||
          !monthPattern.test(row.payrollMonth) || cents(row.amount) <= 0) return review();
      seen.add(row.id);
      const key = match[1].toLowerCase();
      const group = groups.get(key) ?? { originals: [], reversals: [] };
      (match[2] ? group.reversals : group.originals).push(row);
      groups.set(key, group);
    }
    let opening = 0;
    for (const { originals, reversals } of groups.values()) {
      const source = originals.find(row => row.entryDirection === 'debit');
      const destination = originals.find(row => row.entryDirection === 'credit');
      if (originals.length !== 2 || !source || !destination || source.empId !== destination.empId ||
          destination.payrollMonth !== input.month || source.payrollMonth >= input.month ||
          cents(source.amount) !== cents(destination.amount)) return review();
      const plan = planEmployeeMonthCarryover({
        sourceMonth: source.payrollMonth, destinationMonth: destination.payrollMonth,
        sourceBalance: source.amount, destinationBalance: 0, amount: source.amount,
      });
      if (source.entryDate !== plan.sourceDate || destination.entryDate !== plan.destinationDate) return review();
      if (reversals.length) {
        const reverseOf = (original: FundingOpeningRow) => reversals.filter(row =>
          row.empId === original.empId && row.payrollMonth === original.payrollMonth &&
          row.entryDate === original.entryDate && cents(row.amount) === cents(original.amount) &&
          row.entryDirection === (original.entryDirection === 'credit' ? 'debit' : 'credit'));
        if (reversals.length !== 2 || reverseOf(source).length !== 1 || reverseOf(destination).length !== 1) return review();
      } else {
        opening += cents(destination.amount);
        if (!Number.isSafeInteger(opening) || !Number.isSafeInteger(inflow + opening)) return review();
      }
    }
    return result('verified', opening);
  } catch {
    return review();
  }
}

/** Include one opening amount for a whole-branch, single calendar month-to-date scope. */
export function employeeFundingMonthForScope(params: URLSearchParams): string | null {
  if (['newDay','shiftMoveId','userId','paymentMethodKey','paymentMethodId'].some(key => params.has(key)) ||
      params.getAll('dateFrom').length !== 1 || params.getAll('dateTo').length !== 1) return null;
  const from = params.get('dateFrom') || '', to = params.get('dateTo') || '';
  if (!/^\d{4}-\d{2}-01$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
      from.slice(0,7) !== to.slice(0,7) || !monthPattern.test(from.slice(0,7))) return null;
  const time = Date.parse(to + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === to ? from.slice(0,7) : null;
}

export type ProductClaimOpeningRow={moveId:number;tenantId:string;branchId:number;empId:number;creditPostingId:number;sourceMonth:string;destinationMonth:string;amountMinor:number|string;kind:string;originalMoveId:number|null;proof:number};
/** Opening product claim is retained employee money, not new income. */
export function addProductClaimFundingOpening(base:EmployeeFundingOpening,input:{tenantId:string;branchId:number;month:string;rows:ProductClaimOpeningRow[];typedCount:number;present:boolean}):EmployeeFundingOpening{
 const review=():EmployeeFundingOpening=>({...base,openingProductTargetFunding:0,productOpeningStatus:'review'});
 if(!monthPattern.test(input.month)||!Number.isSafeInteger(input.branchId)||input.branchId<=0||!Number.isSafeInteger(input.typedCount)||input.typedCount<0||input.rows.length>2000||input.rows.length!==input.typedCount||(!input.present&&input.typedCount!==0))return review();
 try{
  const moves=new Map<number,ProductClaimOpeningRow>(),reverse=new Set<number>();
  let amount=0;
  for(const row of input.rows){
    const n=Number(row.amountMinor);
    if(!Number.isSafeInteger(n)||n<=0||typeof row.amountMinor==='string'&&!/^\d+$/.test(row.amountMinor)||!Number.isSafeInteger(row.moveId)||row.moveId<=0||moves.has(row.moveId)||!Number.isSafeInteger(row.empId)||row.empId<=0||!Number.isSafeInteger(row.creditPostingId)||row.creditPostingId<=0||
      row.tenantId.toLowerCase()!==input.tenantId.toLowerCase()||row.branchId!==input.branchId||row.destinationMonth!==input.month||!monthPattern.test(row.sourceMonth)||row.sourceMonth>=row.destinationMonth||row.proof!==1)return review();
    moves.set(row.moveId,row);
    if(row.kind==='move'&&row.originalMoveId===null)amount+=n;
    else if(row.kind==='reverse'&&row.originalMoveId!==null){
      const old=moves.get(row.originalMoveId);
      if(!old||old.kind!=='move'||reverse.has(old.moveId)||old.empId!==row.empId||old.creditPostingId!==row.creditPostingId||old.sourceMonth!==row.sourceMonth||Number(old.amountMinor)!==n)return review();
      reverse.add(old.moveId);amount-=n;
    }else return review();
    if(!Number.isSafeInteger(amount)||amount<0)return review();
  }
  const inflow=cents(base.availableInflow)+amount,balance=cents(base.availableBalance)+amount;
  if(!Number.isSafeInteger(inflow)||!Number.isSafeInteger(balance))return review();
  return {...base,openingProductTargetFunding:amount/100,productOpeningStatus:'verified',availableInflow:inflow/100,availableBalance:balance/100};
 }catch{return review();}
}
