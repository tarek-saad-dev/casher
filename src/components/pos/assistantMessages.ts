/**
 * Arabic copy for everything the assistant can say when it refuses or fails.
 *
 * The server keeps English machine-readable codes in the envelope and in the audit rows; this is the
 * only place they become words a cashier reads. Unknown codes get a neutral line, never the raw code.
 */
export type AssistantNotice = { readonly title: string; readonly detail: string };

const NOTICES: Readonly<Record<string, AssistantNotice>> = {
  SESSION_REQUIRED: {
    title: 'انتهت الجلسة',
    detail: 'سجّل الدخول من جديد ثم أعد المحاولة.',
  },
  AGENT_TOOLS_DISABLED: {
    title: 'المساعد غير مفعّل',
    detail: 'الميزة متوقفة حاليًا على هذا الخادم.',
  },
  BRANCH_NOT_IN_PILOT: {
    title: 'المساعد غير متاح لفرعك بعد',
    detail: 'التجربة مفتوحة لفرع واحد فقط في الوقت الحالي.',
  },
  TOOL_CALL_LIMIT: {
    title: 'الطلب أكبر من المسموح',
    detail: 'المساعد يستطيع قراءة ثلاث أدوات في المرة الواحدة. جرّب سؤالًا أقصر أو أضيق.',
  },
  UNKNOWN_TOOL: {
    title: 'طلب غير مفهوم',
    detail: 'لم أجد أداة تناسب هذا الطلب. جرّب صياغة أخرى أو اسأل عن تقرير محدد.',
  },
  INVALID_INPUT: {
    title: 'بيانات ناقصة',
    detail: 'ينقص الطلب معلومة مطلوبة، مثل التاريخ أو رقم الفرع.',
  },
  ROUTE_DENIED: {
    title: 'غير مصرح',
    detail: 'صلاحياتك لا تسمح بقراءة هذه البيانات.',
  },
  ROUTE_ERROR: {
    title: 'تعذر تنفيذ القراءة',
    detail: 'حدث خطأ أثناء جلب البيانات. أعد المحاولة بعد لحظات.',
  },
  AUDIT_UNAVAILABLE: {
    title: 'لم يتم تسجيل العملية',
    detail: 'تعذر تسجيل الطلب، لذلك لم يُنفَّذ. أعد المحاولة.',
  },
  AI_NOT_CONFIGURED: {
    title: 'المساعد غير مهيّأ',
    detail: 'مفتاح النموذج غير مضبوط على هذا الخادم. المساعد سيعمل بعد إضافته.',
  },
  ASSISTANT_TIMEOUT: {
    title: 'الطلب استغرق وقتًا طويلًا',
    detail: 'جرّب سؤالًا أبسط أو أعد المحاولة.',
  },
  ASSISTANT_MODEL_FAILED: {
    title: 'تعذر الوصول للنموذج',
    detail: 'حدث خطأ مؤقت في الخدمة. أعد المحاولة بعد لحظات.',
  },
  ASSISTANT_BAD_OUTPUT: {
    title: 'رد غير مفهوم',
    detail: 'لم أفهم الرد. أعد صياغة السؤال.',
  },
  PAGE_FORBIDDEN: {
    title: 'غير مصرح',
    detail: 'صلاحياتك لا تسمح بفتح هذه الشاشة.',
  },
  ADMIN_REQUIRED: {
    title: 'صلاحية إدارية مطلوبة',
    detail: 'هذه البيانات تحتاج حساب مدير.',
  },
  SUPER_ADMIN_REQUIRED: {
    title: 'صلاحية عليا مطلوبة',
    detail: 'هذه البيانات تحتاج حساب مدير عام.',
  },
  ACTIVE_BRANCH_REQUIRED: {
    title: 'لا يوجد فرع مفتوح',
    detail: 'افتح الفرع أولًا ثم أعد المحاولة.',
  },
  BRANCH_OPERATION_FORBIDDEN: {
    title: 'غير مصرح لهذا الفرع',
    detail: 'صلاحياتك لا تغطي عمليات هذا الفرع.',
  },
  BRANCH_ADMIN_REQUIRED: {
    title: 'صلاحية مدير فرع مطلوبة',
    detail: 'هذه البيانات تحتاج حساب مدير فرع.',
  },
};

const GENERIC: AssistantNotice = {
  title: 'تعذر تنفيذ الطلب',
  detail: 'أعد المحاولة، وإن تكرر الخطأ أبلغ الدعم.',
};

export function assistantNotice(code: string | null | undefined): AssistantNotice {
  if (!code) return GENERIC;
  return NOTICES[code] ?? GENERIC;
}

/** Copy for a turn that finished without an answer the model could give. */
export function assistantReasonNotice(reason: 'answered' | 'rounds_exceeded' | 'no_answer'): AssistantNotice | null {
  if (reason === 'rounds_exceeded') {
    return {
      title: 'الطلب احتاج خطوات أكثر',
      detail: 'المساعد يستطيع استخدام أداتين على الأكثر لكل إجابة. جرّب سؤالًا أضيق.',
    };
  }
  if (reason === 'no_answer') {
    return {
      title: 'لا توجد إجابة',
      detail: 'لم أصل إلى نتيجة من البيانات المتاحة. جرّب صياغة أخرى.',
    };
  }
  return null;
}
