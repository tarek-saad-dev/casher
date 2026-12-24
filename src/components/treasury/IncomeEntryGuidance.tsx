/** Guidance only: the existing forms and their authorization stay in control. */
export default function IncomeEntryGuidance({ pastDate }: { pastDate: boolean }) {
  return (
    <details className="rounded-xl border border-border bg-surface-muted/30 px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">أختار نوع الوارد إزاي؟</summary>
      <dl className="mt-2 space-y-2 text-xs text-muted-foreground">
        <div><dt className="font-semibold text-foreground">رد سلفة</dt><dd>الموظف بيرد مبلغ من سلفة عليه. استخدم «رد سلفة» من دفتر الموظفين.</dd></div>
        <div><dt className="font-semibold text-foreground">تمويل من موظف</dt><dd>الموظف بيموّل المحل، مش بيرد سلفة. استخدم «تمويل من موظف» من دفتر الموظفين.</dd></div>
        <div><dt className="font-semibold text-foreground">إكرامية / تبس</dt><dd>مبلغ للموظف من العميل فوق قيمة الفاتورة. سجّله من زر «تبس» في نقطة البيع.</dd></div>
        <div><dt className="font-semibold text-foreground">إيراد للمحل</dt><dd>لو ده دخل فعلي للمحل اختار «إيراد آخر للمحل». لو دخل الخزنة من غير ربح اختار «تحصيل غير ربحي».</dd></div>
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        {pastDate ? 'لو الحركة تخص يوم سابق، راجع المسؤول عن الفرع لتسجيلها بالطريقة المخصصة وبالتاريخ الصحيح.' : 'لو الخيار المناسب مش ظاهر في حسابك، راجع المسؤول عن الفرع.'}
      </p>
    </details>
  );
}
