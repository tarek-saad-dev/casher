'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Inbox,
  MessageCircle,
  RefreshCw,
  Wifi,
  WifiOff,
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import { Button } from '@/components/ui/button';
import AdminWhatsAppTemplatesPanel from '@/components/admin/whatsapp/AdminWhatsAppTemplatesPanel';
import AdminWhatsAppCampaignsPanel from '@/components/admin/whatsapp/AdminWhatsAppCampaignsPanel';
import AdminWhatsAppGroupsPanel from '@/components/admin/whatsapp/AdminWhatsAppGroupsPanel';
import { useSession } from '@/hooks/useSession';

type StatusPayload = {
  integrationEnabled?: boolean;
  botHealth?: { ok: boolean; reason?: string; httpStatus?: number };
  status?: {
    available?: boolean;
    connected?: boolean;
    chromeConnected?: boolean;
    whatsappReady?: boolean;
    whatsappTabFound?: boolean;
    reason?: string;
  };
};

type Toast = { id: number; type: 'success' | 'error'; message: string };
type Tab = 'templates' | 'campaigns' | 'groups';

function jsonHeaders(res: Response): boolean {
  return (res.headers.get('content-type') || '').includes('application/json');
}

export default function AdminWhatsAppPage() {
  const session = useSession();
  const branchId = session.viewBranch?.branchId ?? session.activeBranch?.branchId ?? null;

  const [tab, setTab] = useState<Tab>('templates');
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [statusLoading, setStatusLoading] = useState(true);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);

  const addToast = useCallback((type: Toast['type'], message: string) => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await fetch('/api/admin/whatsapp/status');
      if (!res.ok) {
        setStatus(null);
        setStatusUnavailable(true);
        return;
      }
      const data = jsonHeaders(res) ? ((await res.json()) as StatusPayload) : null;
      setStatus(data);
      setStatusUnavailable(false);
    } catch {
      setStatus(null);
      setStatusUnavailable(true);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const gatewayAvailable = status?.status?.available === true;
  const whatsappReady = status?.status?.whatsappReady === true;
  const chromeConnected = status?.status?.chromeConnected === true;
  const whatsappTabFound = status?.status?.whatsappTabFound === true;
  const serviceOk = status?.botHealth?.ok === true;
  const fullyConnected =
    status?.status?.connected === true ||
    (gatewayAvailable &&
      chromeConnected &&
      whatsappReady &&
      whatsappTabFound);

  const statusHeadline = statusUnavailable
    ? 'حالة واتساب غير متاحة حالياً'
    : fullyConnected
      ? 'واتساب متصل وجاهز'
      : serviceOk || gatewayAvailable
        ? 'الخدمة تعمل ولكن واتساب غير جاهز'
        : 'حالة واتساب غير متاحة حالياً';

  return (
    <div className="max-w-7xl mx-auto" dir="rtl">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="واتساب"
          description="إدارة اتصال واتساب ورسائل النظام والحملات"
        />
        <Link
          href="/admin/whatsapp/inbox"
          className="inline-flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm text-primary hover:bg-primary/15"
        >
          <Inbox className="h-4 w-4" />
          صندوق الوارد
        </Link>
      </div>

      <section className="rounded-2xl border border-border bg-surface p-5 mb-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold text-foreground">حالة الاتصال</h2>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void loadStatus()}
            disabled={statusLoading}
            className="gap-2"
          >
            <RefreshCw className={`h-4 w-4 ${statusLoading ? 'animate-spin' : ''}`} />
            تحديث الحالة
          </Button>
        </div>

        {statusLoading && !status && !statusUnavailable ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />
            ))}
          </div>
        ) : statusUnavailable ? (
          <p className="text-sm text-muted-foreground">
            حالة واتساب غير متاحة حالياً. يمكنك متابعة إدارة الرسائل بشكل طبيعي.
          </p>
        ) : (
          <div className="space-y-3">
            <p
              className={`text-sm font-medium ${
                fullyConnected
                  ? 'text-success'
                  : serviceOk || gatewayAvailable
                    ? 'text-warning'
                    : 'text-muted-foreground'
              }`}
            >
              {statusHeadline}
            </p>
            {fullyConnected ? (
              <details>
                <summary className="min-h-11 cursor-pointer py-2 text-sm text-muted-foreground">
                  تفاصيل الاتصال (الخدمة وChrome وواتساب)
                </summary>
                <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
                  <StatusTiles
                    serviceOk={serviceOk}
                    chromeConnected={chromeConnected}
                    whatsappReady={whatsappReady}
                    whatsappTabFound={whatsappTabFound}
                  />
                </div>
              </details>
            ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatusTiles
                serviceOk={serviceOk}
                chromeConnected={chromeConnected}
                whatsappReady={whatsappReady}
                whatsappTabFound={whatsappTabFound}
              />
            </div>
            )}
          </div>
        )}
      </section>

      <div className="scrollbar-none mb-6 flex gap-2 overflow-x-auto border-b border-border pb-1">
        <button
          type="button"
          onClick={() => setTab('templates')}
          className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'templates'
              ? 'bg-primary/15 text-primary border-b-2 border-primary'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          القوالب
        </button>
        <button
          type="button"
          onClick={() => setTab('campaigns')}
          className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'campaigns'
              ? 'bg-primary/15 text-primary border-b-2 border-primary'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          الحملات
        </button>
        <button
          type="button"
          onClick={() => setTab('groups')}
          className={`min-h-11 shrink-0 whitespace-nowrap rounded-t-lg px-4 py-2 text-sm font-medium transition-colors ${
            tab === 'groups'
              ? 'bg-primary/15 text-primary border-b-2 border-primary'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          الجروبات
        </button>
      </div>

      {tab === 'templates' ? (
        <AdminWhatsAppTemplatesPanel branchId={branchId} onToast={addToast} />
      ) : tab === 'campaigns' ? (
        <AdminWhatsAppCampaignsPanel branchId={branchId} onToast={addToast} />
      ) : (
        <AdminWhatsAppGroupsPanel onToast={addToast} />
      )}

      <div className="fixed bottom-4 left-4 right-4 sm:right-auto z-[100] flex max-w-sm flex-col gap-2">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg ${
              toast.type === 'success'
                ? 'bg-success-soft border-success/40 text-success'
                : 'bg-destructive-soft border-destructive/40 text-destructive'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatusTiles({
  serviceOk,
  chromeConnected,
  whatsappReady,
  whatsappTabFound,
}: {
  serviceOk: boolean;
  chromeConnected: boolean;
  whatsappReady: boolean;
  whatsappTabFound: boolean;
}) {
  return (
    <>
              <StatusTile
                ok={serviceOk}
                label={serviceOk ? 'الخدمة متاحة' : 'الخدمة غير متاحة'}
                hint="حالة الخدمة"
              />
              <StatusTile
                ok={chromeConnected}
                label={chromeConnected ? 'Chrome متصل' : 'Chrome غير متصل'}
                hint="Chrome Connected"
              />
              <StatusTile
                ok={whatsappReady}
                label={whatsappReady ? 'جاهز' : 'غير جاهز'}
                hint="WhatsApp Ready"
              />
              <StatusTile
                ok={whatsappTabFound}
                label={whatsappTabFound ? 'تاب واتساب موجود' : 'تاب واتساب غير موجود'}
                hint="WhatsApp Tab"
              />
    </>
  );
}

function StatusTile({
  ok,
  label,
  hint,
}: {
  ok: boolean;
  label: string;
  hint: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-background/40 px-3 py-3">
      <p className="text-xs text-muted-foreground">{hint}</p>
      <div className="mt-1.5 flex items-center gap-2">
        {ok ? (
          <Wifi className="h-4 w-4 text-success" />
        ) : (
          <WifiOff className="h-4 w-4 text-muted-foreground" />
        )}
        <span className={ok ? 'text-sm font-medium text-success' : 'text-sm text-foreground'}>
          {label}
        </span>
      </div>
    </div>
  );
}
