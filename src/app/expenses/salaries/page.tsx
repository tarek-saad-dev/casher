'use client';

import { useEffect, useState } from 'react';
import { Banknote, Users, CalendarCheck, Wallet } from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import PayrollSummaryTab   from '@/components/payroll/PayrollSummaryTab';
import PayrollSettingsTab  from '@/components/payroll/PayrollSettingsTab';
import AttendanceTab       from '@/components/payroll/AttendanceTab';
import AdvancesTab         from '@/components/payroll/AdvancesTab';

const TABS = [
  { id: 'summary',    label: 'ملخص المرتبات',      icon: Banknote },
  { id: 'settings',   label: 'إعدادات الموظفين',    icon: Users },
  { id: 'attendance', label: 'الحضور والانصراف',    icon: CalendarCheck },
  { id: 'advances',   label: 'السلف والخصومات',      icon: Wallet },
] as const;

type TabId = typeof TABS[number]['id'];

export default function SalariesPage() {
  const [activeTab, setActiveTab] = useState<TabId>('summary');

  // Restore tab from ?tab= so Back/Forward and shared links keep place.
  useEffect(() => {
    const tab = new URLSearchParams(window.location.search).get('tab');
    if (tab && TABS.some((t) => t.id === tab)) setActiveTab(tab as TabId);
  }, []);

  const selectTab = (id: TabId) => {
    setActiveTab(id);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', id);
    window.history.replaceState(null, '', url);
  };

  return (
    <div className="p-3 sm:p-6 max-w-7xl mx-auto space-y-5" dir="rtl">
      <PageHeader
        title="مرتبات العاملين"
        description="إدارة الرواتب والتارجت والحضور والسلف للموظفين"
      />

      {/* ── Tabs ── */}
      <div role="tablist" aria-label="أقسام المرتبات" className="flex max-w-full gap-1 overflow-x-auto p-1 bg-zinc-900/60 border border-zinc-800/60 rounded-xl w-fit">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            onClick={() => selectTab(id)}
            className={`flex min-h-11 shrink-0 items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all md:min-h-0 ${
              activeTab === id
                ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                : 'text-zinc-400 hover:text-white hover:bg-zinc-800/60'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      {/* ── Tab Content ── */}
      {activeTab === 'summary'    && <PayrollSummaryTab />}
      {activeTab === 'settings'   && <PayrollSettingsTab />}
      {activeTab === 'attendance' && <AttendanceTab />}
      {activeTab === 'advances'   && <AdvancesTab />}
    </div>
  );
}
