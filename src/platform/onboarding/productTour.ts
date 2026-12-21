export type TourStep = { target: string; title: string; instruction: string };
export type ProductTour = { path: string; apps: readonly string[]; title: string; steps: readonly TourStep[] };
export const PRODUCT_TOURS: readonly ProductTour[] = [
  { path:'/income/pos', apps:['pos'], title:'أول فاتورة', steps:[
    {target:'pos-employee',title:'اختار الموظف',instruction:'حدد الموظف اللي قدم الخدمة للعميل.'},
    {target:'pos-catalog',title:'ضيف الخدمة',instruction:'اختار الخدمة أو الباقة الفعلية من الكتالوج، وراجع السعر.'},
    {target:'pos-invoice',title:'راجع الفاتورة والدفع',instruction:'افتح الفاتورة على الموبايل أو راجعها بجانب الكتالوج. اتأكد من الإجمالي وطريقة الدفع. احفظ بنفسك فقط لو العملية حقيقية.'},
  ]},
  { path:'/bookings', apps:['booking'], title:'أول حجز',steps:[
    {target:'booking-new',title:'ابدأ حجز جديد',instruction:'اضغط حجز جديد بنفسك، وحدد بيانات العميل والخدمة والموعد المتاح. راجع التفاصيل قبل التأكيد.'},
  ]},
  { path:'/treasury/daily', apps:['treasury'], title:'تسجيل مصروف',steps:[
    {target:'treasury-expense',title:'حدد المصروف وتاريخه',instruction:'افتح قائمة «حركة بتاريخ سابق» واختار مصروف لتسجيل مصروف في يوم سابق. راجع اليوم والتصنيف والمبلغ وطريقة الدفع قبل الحفظ. لا تسجل مصروفًا وهميًا للتجربة.'},
  ]},
  { path:'/admin/hr', apps:['attendance','payroll'], title:'إضافة موظف',steps:[
    {target:'hr-new',title:'افتح بيانات الموظف',instruction:'اختار موظف جديد، واملأ البيانات الحقيقية. راجع الوظيفة والفرع والاتفاق قبل الحفظ.'},
  ]},
  { path:'/reports/monthly', apps:['reports'], title:'قراءة تقرير شهري',steps:[
    {target:'report-period',title:'اختار الفترة',instruction:'حدد الشهر والسنة اللي عايز تراجعهم.'},
    {target:'report-refresh',title:'اعرض التقرير',instruction:'اضغط تحديث التقرير لعرض الأرقام الفعلية. راجع الإيرادات والمصروفات وصافي الربح.'},
  ]},
];

export function resolveProductTour(input: { pathname:string; tenantCode:string; industry:string|null; subscribed:boolean; admin:boolean; partnerOnly:boolean; installed:readonly string[]; allowed:boolean }): ProductTour | null {
  if(!input.subscribed || !input.admin || input.partnerOnly || !input.allowed || input.industry!=='salon' || !/^DRVO_[A-F0-9]{10}$/.test(input.tenantCode)) return null;
  return PRODUCT_TOURS.find(t=>t.path===input.pathname && t.apps.some(app=>input.installed.includes(app)))??null;
}

export function nextTourIndex(index:number,length:number,direction:1|-1):number {
  return Math.max(0,Math.min(length-1,index+direction));
}
