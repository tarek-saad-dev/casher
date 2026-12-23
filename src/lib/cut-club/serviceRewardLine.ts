/**
 * CUT CLUB service rewards at the cashier. A reward names one service and acts on
 * exactly one line of that service already on the invoice:
 * - FREE_SERVICE: the line becomes 100% off.
 * - DISCOUNT_PERCENT (rewards v2): the line gets the reward's percent off.
 * A discount never stacks on a line that already has a discount, so the customer
 * gets exactly what the reward says. Pure: shared by the POS modal and the sale state.
 */
export type RewardCartLine=Readonly<{id:string;ProID:number;Qty:number;SPrice:number;Dis:number;DisVal:number}>;
export type ServiceRewardKind='FREE_SERVICE'|'DISCOUNT_PERCENT';

export function findServiceRewardLine<T extends RewardCartLine>(lines:readonly T[],proId:number,kind:ServiceRewardKind):T|undefined{
  return lines.find(l=>l.ProID===proId&&l.Qty===1&&l.SPrice>0&&
    (kind==='FREE_SERVICE'?l.Dis<100:l.Dis===0&&l.DisVal===0));
}

/** Arabic reason the cashier can't apply this voucher yet, or null. Other voucher kinds are left alone. */
export function serviceRewardBlockedReason(
  v:{item:{itemType:string;serviceId:number|null;value:number|null}},
  lines:readonly RewardCartLine[],
  serviceDiscountRewards:boolean,
):string|null{
  const kind=v.item.itemType;
  const serviceBound=kind==='FREE_SERVICE'||(serviceDiscountRewards&&kind==='DISCOUNT_PERCENT'&&v.item.serviceId!==null);
  if(!serviceBound)return null;
  if(v.item.serviceId===null)return 'المكافأة دي مش مربوطة بخدمة في الكاشير';
  if(kind==='DISCOUNT_PERCENT'){
    const p=Number(v.item.value);
    if(!Number.isSafeInteger(p)||p<1||p>99)return 'نسبة الخصم في المكافأة دي مش سليمة';
  }
  if(!lines.some(l=>l.ProID===v.item.serviceId))return 'ضيف الخدمة دي للفاتورة الأول وبعدين طبّق المكافأة';
  if(!findServiceRewardLine(lines,v.item.serviceId,kind as ServiceRewardKind))
    return kind==='DISCOUNT_PERCENT'
      ?'الخدمة دي عليها خصم بالفعل. شيل الخصم الأول، الخصم ده مبيتجمعش مع خصم تاني'
      :'الخدمة دي مجانية بالفعل في الفاتورة';
  return null;
}
