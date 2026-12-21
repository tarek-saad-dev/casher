'use client';

import Link from 'next/link';
import { ShieldOff } from 'lucide-react';

export default function ForbiddenPage() {
  return (
    <div className="min-h-full bg-background flex items-center justify-center p-3 sm:p-6">
      <div className="text-center space-y-6 max-w-md">
        <div className="mx-auto w-20 h-20 rounded-full bg-destructive-soft border border-destructive/20 flex items-center justify-center">
          <ShieldOff className="w-10 h-10 text-destructive" />
        </div>
        <div>
          <h1 className="text-3xl font-bold text-destructive mb-2">403</h1>
          <h2 className="text-xl font-semibold text-foreground mb-3">غير مصرح بالوصول</h2>
          <p className="text-muted-foreground text-sm">
            ليس لديك صلاحية لعرض هذه الصفحة. تواصل مع مدير النظام لطلب الوصول.
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-muted hover:bg-secondary-hover text-foreground rounded-xl text-sm font-medium transition-colors border border-border"
        >
          العودة للرئيسية
        </Link>
      </div>
    </div>
  );
}
