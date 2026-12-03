/** Client-only guidance. The quote/commit transaction remains authoritative. */
export type DecemberPreview = {
 active:boolean;registered:boolean;identityReview:boolean;alreadyRedeemed:boolean;
 firstVisit:boolean;studentVerified:boolean;clubLinked:boolean;confirmed:number;pending:number;
 partialPercent:number;eligibleServiceIds?:number[];
};
export type DecemberRule={code:string;percent:number};
export const decemberRuleLabels:Record<string,string>={FIRST_VISIT:'أول زيارة',STUDENT:'طالب',CUT_CLUB:'عضوية CUT CLUB',MULTI_SERVICE:'خدمتان مختلفتان',REFERRAL:'الصحاب'};
export function decemberErrorMessage(code:unknown){
 const messages:Record<string,string>={
 DECEMBER_REGISTRATION_REQUIRED:'اعتمد تسجيل العميل أولًا، ثم أعد حساب الخصم.',
 DECEMBER_IDENTITY_REVIEW:'رقم العميل يحتاج مراجعة الإدارة قبل تطبيق العرض.',
 DECEMBER_ALREADY_REDEEMED:'العميل استخدم عرض ديسمبر من قبل.',
 DECEMBER_INELIGIBLE_SERVICE:'العرض على خدمات الشعر والدقن المؤهلة فقط. افصل الخدمات الأخرى.',
 DECEMBER_INELIGIBLE_CART:'راجع سعر الخدمة والحلاق والكمية، وألغِ أي خصم آخر.',
 DECEMBER_INVALID_CART:'اختار العميل وأضف الخدمات المؤهلة.',
 DECEMBER_NO_DISCOUNT:'العميل لا يحقق أي شرط خصم حاليًا.',
 DECEMBER_ZERO_PAYMENT_NOT_READY:'مسار الفاتورة المجانية غير جاهز. راجع الإدارة.',
 DECEMBER_CHECKOUT_DISABLED:'خصم ديسمبر غير متاح الآن.',
 DECEMBER_STAGING_ONLY:'تعذر التحقق من الفرع أو بيئة التشغيل. راجع الإدارة.',
 IDENTITY_MISMATCH:'الكود أو الرقم لا يطابق العميل المختار. اختار العميل الصحيح.',
 IDENTITY_DUPLICATE_REVIEW:'يوجد أكثر من عميل بنفس الرقم. راجع الإدارة.',
 CLIENT_ALREADY_LINKED:'العميل مرتبط بتسجيل آخر. راجع الإدارة.',
 STUDENT_DATA_REQUIRED:'بيانات الدراسة ناقصة. راجع التسجيل قبل اعتماد الكارنيه.',
 REVIEW_CONFLICT:'التسجيل غير متاح للاعتماد أو مرتبط بعميل آخر.',
 RECEPTION_ACCESS_REQUIRED:'لا توجد صلاحية لاعتماد التسجيل. راجع الإدارة.',
 INVALID_CODE:'راجع كود صاحب الدعوة.',
 INVALID_REQUEST:'راجع رقم الموبايل أو كود ديسمبر.',
 NOT_FOUND:'لا يوجد تسجيل مطابق.',
 CAMPAIGN_UNAVAILABLE:'خدمة عرض ديسمبر غير متاحة الآن. حاول التحديث.',
 };
 return typeof code==='string'&&Object.prototype.hasOwnProperty.call(messages,code)?messages[code]:'تعذر إتمام إجراء ديسمبر. حدّث الحالة وراجع الإدارة إذا استمرت المشكلة.';
}
export function decemberBlockReason(preview:DecemberPreview|null,items:readonly {ProID:number;EmpID:number;Dis:number;DisVal:number;packageMeta?:unknown}[],canApply:boolean){
 if(!preview)return 'حدّث حالة تسجيل العميل أولًا.';
 if(!preview.active)return 'الحملة غير مفعلة.';
 if(preview.alreadyRedeemed)return 'العميل استخدم العرض من قبل.';
 if(preview.identityReview)return 'رقم العميل يحتاج مراجعة الإدارة.';
 if(!preview.registered)return 'اعتمد تسجيل العميل أولًا.';
 if(!items.length)return 'أضف خدمة شعر أو دقن مؤهلة.';
 if(!preview.eligibleServiceIds?.length)return 'قائمة الخدمات المؤهلة غير متاحة. حدّث الحالة.';
 if(items.some(i=>i.packageMeta||!preview.eligibleServiceIds!.includes(i.ProID)))return 'افصل الخدمات غير المؤهلة في فاتورة أخرى.';
 if(items.some(i=>!i.EmpID||i.Dis!==0||i.DisVal!==0))return 'اختار الحلاق وألغِ خصومات الخدمات الأخرى.';
 if(!canApply)return 'ألغِ الخصم الآخر أو انتظر انتهاء الحفظ.';
 return null;
}

export type DecemberGroupContext={code:string;version:number};
export type DecemberGroupTarget={groupCode:string;registrationCode:string;customer:import('@/lib/types').Customer|null;prefill?:{name:string;phone:string}};
export function decemberGroupSwitchBlock(input:{items:number;discountPercent:number;discountValue:number;editing:boolean;handoff:boolean;busy:boolean;claim:boolean;notes?:string}){
 if(input.busy)return 'انتظر انتهاء العملية الحالية.';
 if(input.editing||input.handoff)return 'أنهِ الفاتورة الحالية أو طلب الحلاق قبل الانتقال.';
 if(input.claim||input.items>0||input.discountPercent!==0||input.discountValue!==0||input.notes?.trim())return 'احفظ الفاتورة الحالية أو أفرغها بنفسك قبل الانتقال. لن تُنقل الخدمات لعميل آخر.';
 return null;
}
export function decemberFriendTier(count:number,rates:readonly [number,number,number]){
 return count>0?rates[Math.min(3,count)-1]:0;
}
