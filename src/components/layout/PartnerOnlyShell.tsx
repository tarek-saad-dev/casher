'use client';

import { LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSession } from '@/hooks/useSession';
import { usePathname } from 'next/navigation';
import { useMainScrollRestoration } from '@/components/layout/useMainScrollRestoration';

interface PartnerOnlyShellProps {
  children: React.ReactNode;
}

export default function PartnerOnlyShell({ children }: PartnerOnlyShellProps) {
  const { logout } = useSession();
  const mainRef = useMainScrollRestoration(usePathname());

  return (
    <div className="app-safe-bottom flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden">
      <header className="app-safe-topbar flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 sm:px-4 print:hidden">
        <p className="text-sm font-bold text-foreground truncate">تقرير الشركاء</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => logout()}
          aria-label="تسجيل الخروج"
          className="gap-1.5 min-h-11 shrink-0 px-3"
        >
          <LogOut className="h-4 w-4" aria-hidden />
          <span className="text-sm">خروج</span>
        </Button>
      </header>
      <main ref={mainRef} className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden w-full">
        {children}
      </main>
    </div>
  );
}
