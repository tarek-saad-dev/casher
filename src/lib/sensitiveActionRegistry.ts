/**
 * Sensitive Action Registry
 *
 * Central metadata for every audited operation.  Keeps Arabic labels,
 * risk levels, entity mapping, and the set of sensitive fields that
 * must never be stored in audit JSON.
 */

export type SensitiveRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface SensitiveActionMetadata {
  actionType: string;
  label: string;
  entityType: string;
  riskLevel: SensitiveRiskLevel;
  requiresReason: boolean;
  sensitiveFields: string[];
}

export const SENSITIVE_ACTIONS: Record<string, SensitiveActionMetadata> = {
  edit_expense: {
    actionType: 'edit_expense',
    label: 'تعديل مصروف',
    entityType: 'TblCashMove',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  delete_expense: {
    actionType: 'delete_expense',
    label: 'حذف مصروف',
    entityType: 'TblCashMove',
    riskLevel: 'high',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  edit_income: {
    actionType: 'edit_income',
    label: 'تعديل إيراد',
    entityType: 'TblCashMove',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  delete_income: {
    actionType: 'delete_income',
    label: 'حذف إيراد',
    entityType: 'TblCashMove',
    riskLevel: 'high',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  historical_invoice_line_type_correction: {
    actionType: 'historical_invoice_line_type_correction',
    label: 'تصحيح نوع بند فاتورة تاريخية بمصدر مثبت',
    entityType: 'TblinvServDetail',
    riskLevel: 'high',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  versioned_reissue_invoice: {
    actionType:'versioned_reissue_invoice',
    label:'تصحيح وإعادة إصدار نسخة من نفس الفاتورة',
    entityType:'TblinvServHead',
    riskLevel:'high',
    requiresReason:true,
    sensitiveFields:['password','token','secret','cookie'],
  },
  edit_invoice: {
    actionType: 'edit_invoice',
    label: 'تعديل فاتورة مبيعات',
    entityType: 'TblinvServHead',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  transfer_invoice_branch: {
    actionType: 'transfer_invoice_branch',
    label: 'نقل فاتورة إلى فرع آخر',
    entityType: 'TblinvServHead',
    riskLevel: 'high',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  delete_invoice: {
    actionType: 'delete_invoice',
    label: 'حذف فاتورة مبيعات',
    entityType: 'TblinvServHead',
    riskLevel: 'critical',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  treasury_transfer: {
    actionType: 'treasury_transfer',
    label: 'تحويل في الخزنة',
    entityType: 'TblCashMove',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  close_day: {
    actionType: 'close_day',
    label: 'تقفيل اليوم',
    entityType: 'TblNewDay',
    riskLevel: 'critical',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  close_shift_recon: {
    actionType: 'close_shift_recon',
    label: 'تقفيل الوردية',
    entityType: 'TblShiftMove',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  update_user_roles: {
    actionType: 'update_user_roles',
    label: 'تعديل صلاحيات مستخدم',
    entityType: 'TblUserRoles',
    riskLevel: 'critical',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  update_page_access: {
    actionType: 'update_page_access',
    label: 'تعديل صلاحيات صفحة',
    entityType: 'TblSystemPages',
    riskLevel: 'critical',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  delete_cash_move: {
    actionType: 'delete_cash_move',
    label: 'حذف حركة خزنة',
    entityType: 'TblCashMove',
    riskLevel: 'critical',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  create_page: {
    actionType: 'create_page',
    label: 'إنشاء صفحة جديدة',
    entityType: 'TblSystemPages',
    riskLevel: 'medium',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  BRANCH_SESSION_SWITCH: {
    actionType: 'BRANCH_SESSION_SWITCH',
    label: 'تبديل الفرع النشط',
    entityType: 'TblBranch',
    riskLevel: 'medium',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie', 'authorization'],
  },
  BRANCH_SESSION_SWITCH_DENIED: {
    actionType: 'BRANCH_SESSION_SWITCH_DENIED',
    label: 'رفض تبديل الفرع',
    entityType: 'TblBranch',
    riskLevel: 'medium',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie', 'authorization'],
  },
  create_user: {
    actionType: 'create_user',
    label: 'إضافة مستخدم',
    entityType: 'TblUser',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'Password', 'newPassword', 'pwd'],
  },
  update_user: {
    actionType: 'update_user',
    label: 'تعديل مستخدم',
    entityType: 'TblUser',
    riskLevel: 'critical',
    requiresReason: false,
    sensitiveFields: ['password', 'Password', 'newPassword', 'pwd'],
  },
  restore_user: {
    actionType: 'restore_user',
    label: 'استعادة مستخدم',
    entityType: 'TblUser',
    riskLevel: 'high',
    requiresReason: false,
    sensitiveFields: ['password', 'Password', 'newPassword', 'pwd'],
  },
  delete_user: {
    actionType: 'delete_user',
    label: 'حذف مستخدم',
    entityType: 'TblUser',
    riskLevel: 'critical',
    requiresReason: false,
    sensitiveFields: ['password', 'Password', 'newPassword', 'pwd'],
  },
  restore_service: {
    actionType: 'restore_service',
    label: 'استعادة خدمة',
    entityType: 'TblPro',
    riskLevel: 'medium',
    requiresReason: false,
    sensitiveFields: ['password', 'token', 'secret', 'cookie'],
  },
  pause_public_booking: {
    actionType: 'pause_public_booking',
    label: 'إيقاف الحجز العام',
    entityType: 'QueueBookingSettings',
    riskLevel: 'high',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie', 'phone', 'planToken', 'accessToken'],
  },
  resume_public_booking: {
    actionType: 'resume_public_booking',
    label: 'استئناف الحجز العام',
    entityType: 'QueueBookingSettings',
    riskLevel: 'high',
    requiresReason: true,
    sensitiveFields: ['password', 'token', 'secret', 'cookie', 'phone', 'planToken', 'accessToken'],
  },
};

export function getSensitiveAction(actionType: string): SensitiveActionMetadata {
  const meta = SENSITIVE_ACTIONS[actionType];
  if (!meta) {
    return {
      actionType,
      label: actionType,
      entityType: 'unknown',
      riskLevel: 'high',
      requiresReason: true,
      sensitiveFields: ['password', 'token', 'secret', 'cookie'],
    };
  }
  return meta;
}
