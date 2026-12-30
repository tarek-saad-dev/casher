'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Crown, Users, Coins, TrendingUp, TrendingDown, RefreshCw,
  Search, Filter, Plus, Minus, RotateCcw, Eye, Loader2,
  AlertCircle, CheckCircle2, X, Calendar, Receipt,
  ChevronLeft, ChevronRight, Award, Wallet, History
} from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import KpiCard from '@/components/shared/KpiCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { useOperationalToast } from '@/components/session/OperationalToast';
import LoyaltyClientCards from '@/components/admin/loyalty/LoyaltyClientCards';

// Toasts go through the app shell's operational toast (success/error variants).

// Types
interface LoyaltyTier {
  TierID: number;
  TierCode: string;
  TierNameAr: string;
  TierNameEn: string;
  MinLifetimePoints: number;
  PointsMultiplier: number;
}

interface LoyaltyClient {
  ClientID: number;
  ClientName: string;
  Phone: string;
  ClientLoyaltyID: number | null;
  PointsBalance: number;
  LifetimeEarnedPoints: number;
  LifetimeRedeemedPoints: number;
  LifetimeAdjustedPoints: number;
  TierID: number | null;
  TierNameAr: string | null;
  TierNameEn: string | null;
  TierCode: string | null;
  TotalVisits: number;
  TotalSpend: number;
  LastVisitDate: string | null;
  LastEarnAt: string | null;
  IsActive: boolean;
}

interface LoyaltyStats {
  totalLoyaltyClients: number;
  totalPointsBalance: number;
  totalLifetimeEarned: number;
  totalLifetimeAdjusted: number;
  totalVisits: number;
  totalSpend: number;
  bronzeCount: number;
  silverCount: number;
  goldCount: number;
  vipCount: number;
  todayEarnedPoints: number;
  todayManualAdjustments: number;
  todayReversedPoints: number;
}

interface LedgerEntry {
  LedgerID: number;
  ClientID?: number;
  ClientName?: string;
  Phone?: string;
  MovementType: 'EARN_SALE' | 'ADJUST_ADD' | 'ADJUST_SUBTRACT' | 'REVERSAL' | 'REDEEM';
  PointsDelta: number;
  PointsBefore: number;
  PointsAfter: number;
  SourceInvID: number | null;
  SourceInvType: string | null;
  InvoiceAmount: number | null;
  Notes: string | null;
  CreatedAt: string;
}

interface ClientDetail {
  client: {
    ClientID: number;
    ClientName: string;
    Phone: string;
  };
  loyalty: {
    ClientLoyaltyID: number;
    PointsBalance: number;
    LifetimeEarnedPoints: number;
    LifetimeRedeemedPoints: number;
    LifetimeAdjustedPoints: number;
    TierCode: string;
    TierNameAr: string;
    TotalVisits: number;
    TotalSpend: number;
    LastVisitDate: string | null;
    LastEarnAt: string | null;
  } | null;
  recentLedger: LedgerEntry[];
  stats: {
    totalEarnedFromSales: number;
    totalManualAdjustments: number;
    totalReversed: number;
    currentBalance: number;
  };
}

const tierColors: Record<string, { bg: string; text: string; border: string }> = {
  'BRONZE': { bg: 'bg-warning-soft', text: 'text-warning', border: 'border-warning/30' },
  'SILVER': { bg: 'bg-muted-foreground/20', text: 'text-muted-foreground', border: 'border-border/30' },
  'GOLD': { bg: 'bg-warning-soft', text: 'text-warning', border: 'border-warning/30' },
  'VIP': { bg: 'bg-brand-soft', text: 'text-brand', border: 'border-brand/30' },
};

const movementTypeLabels: Record<string, { label: string; color: string }> = {
  'EARN_SALE': { label: 'نقاط من فاتورة', color: 'text-warning' },
  'ADJUST_ADD': { label: 'إضافة يدوية', color: 'text-success' },
  'ADJUST_SUBTRACT': { label: 'خصم يدوي', color: 'text-destructive' },
  'REVERSAL': { label: 'عكس نقاط', color: 'text-warning' },
  'REDEEM': { label: 'استبدال', color: 'text-info' },
  'POINTS_EXPIRED': { label: 'انتهت صلاحيتها (90 يوم من غير زيارة)', color: 'text-muted-foreground' },
};

export default function LoyaltyPage() {
  const { showToast, showErrorToast } = useOperationalToast();
  const toast = useMemo(() => ({ success: showToast, error: showErrorToast }), [showToast, showErrorToast]);
  // State
  const [stats, setStats] = useState<LoyaltyStats | null>(null);
  const [clients, setClients] = useState<LoyaltyClient[]>([]);
  const [tiers, setTiers] = useState<LoyaltyTier[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('clients');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Safe date format function
  const formatDate = (dateString: string | null) => {
    if (!dateString) return '-';
    if (mounted) {
      return new Date(dateString).toLocaleDateString('ar-EG-u-nu-latn');
    }
    return new Date(dateString).toISOString().split('T')[0];
  };

  const formatDateTime = (dateString: string) => {
    if (mounted) {
      return new Date(dateString).toLocaleString('ar-EG-u-nu-latn');
    }
    return new Date(dateString).toISOString();
  };

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTier, setSelectedTier] = useState('');
  const [hasPointsOnly, setHasPointsOnly] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  // Modals state
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [reverseModalOpen, setReverseModalOpen] = useState(false);
  const [detailDrawerOpen, setDetailDrawerOpen] = useState(false);
  const [selectedClient, setSelectedClient] = useState<LoyaltyClient | null>(null);
  const [clientDetail, setClientDetail] = useState<ClientDetail | null>(null);

  // Form state
  const [adjustType, setAdjustType] = useState<'add' | 'subtract'>('add');
  const [adjustPoints, setAdjustPoints] = useState('');
  const [adjustNotes, setAdjustNotes] = useState('');
  const [reverseInvId, setReverseInvId] = useState('');
  const [reverseInvType, setReverseInvType] = useState('مبيعات');
  const [reverseNotes, setReverseNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Ledger state
  const [globalLedger, setGlobalLedger] = useState<LedgerEntry[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerTotalPages, setLedgerTotalPages] = useState(1);

  // Fetch stats
  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch('/api/loyalty/stats');
      if (res.ok) {
        const data = await res.json();
        setStats(data);
      }
    } catch (err) {
      console.error('Failed to fetch stats:', err);
    }
  }, []);

  // Fetch tiers
  const fetchTiers = useCallback(async () => {
    try {
      const res = await fetch('/api/loyalty/tiers');
      if (res.ok) {
        const data = await res.json();
        setTiers(data);
      }
    } catch (err) {
      console.error('Failed to fetch tiers:', err);
    }
  }, []);

  // Fetch clients
  const fetchClients = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (searchQuery) params.set('search', searchQuery);
      if (selectedTier) params.set('tierCode', selectedTier);
      if (hasPointsOnly) params.set('hasPoints', 'true');
      params.set('page', currentPage.toString());
      params.set('limit', '20');

      const res = await fetch(`/api/loyalty/clients?${params}`);
      if (res.ok) {
        const data = await res.json();
        setClients(data.clients);
        setTotalPages(data.pagination.totalPages);
      } else {
        toast.error('فشل في تحميل قائمة العملاء');
      }
    } catch (err) {
      console.error('Failed to fetch clients:', err);
      toast.error('فشل في تحميل قائمة العملاء');
    } finally {
      setLoading(false);
    }
  }, [searchQuery, selectedTier, hasPointsOnly, currentPage, toast]);

  // Fetch global ledger
  const fetchGlobalLedger = useCallback(async () => {
    setLedgerLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', ledgerPage.toString());
      params.set('limit', '20');

      const res = await fetch(`/api/loyalty/ledger?${params}`);
      if (res.ok) {
        const data = await res.json();
        setGlobalLedger(data.ledger);
        setLedgerTotalPages(data.pagination.totalPages);
      }
    } catch (err) {
      console.error('Failed to fetch ledger:', err);
    } finally {
      setLedgerLoading(false);
    }
  }, [ledgerPage]);

  // Fetch client detail
  const fetchClientDetail = useCallback(async (clientId: number) => {
    try {
      const res = await fetch(`/api/loyalty/client/${clientId}`);
      if (res.ok) {
        const data = await res.json();
        setClientDetail(data);
      } else {
        toast.error('فشل في تحميل تفاصيل العميل');
      }
    } catch (err) {
      console.error('Failed to fetch client detail:', err);
      toast.error('فشل في تحميل تفاصيل العميل');
    }
  }, [toast]);

  // Initial load
  useEffect(() => {
    fetchStats();
    fetchTiers();
  }, [fetchStats, fetchTiers]);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  useEffect(() => {
    if (activeTab === 'ledger') {
      fetchGlobalLedger();
    }
  }, [activeTab, fetchGlobalLedger]);

  // Handlers
  const handleSearch = () => {
    setCurrentPage(1);
    fetchClients();
  };

  const handleReset = () => {
    setSearchQuery('');
    setSelectedTier('');
    setHasPointsOnly(false);
    setCurrentPage(1);
    fetchClients();
  };

  const openAdjustModal = (client: LoyaltyClient, type: 'add' | 'subtract') => {
    setSelectedClient(client);
    setAdjustType(type);
    setAdjustPoints('');
    setAdjustNotes('');
    setAdjustModalOpen(true);
  };

  const openDetailDrawer = async (client: LoyaltyClient) => {
    setSelectedClient(client);
    setDetailDrawerOpen(true);
    await fetchClientDetail(client.ClientID);
  };

  const handleAdjustPoints = async () => {
    if (!selectedClient) return;

    const points = parseInt(adjustPoints, 10);
    if (isNaN(points) || points <= 0) {
      toast.error('الرجاء إدخال عدد نقاط صحيح');
      return;
    }

    if (!adjustNotes.trim()) {
      toast.error('الملاحظات مطلوبة');
      return;
    }

    const pointsDelta = adjustType === 'add' ? points : -points;

    // Check if subtracting more than balance
    if (adjustType === 'subtract' && points > selectedClient.PointsBalance) {
      toast.error('رصيد النقاط غير كافٍ للخصم');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/loyalty/adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: selectedClient.ClientID,
          pointsDelta,
          notes: adjustNotes.trim()
        })
      });

      if (res.ok) {
        toast.success(adjustType === 'add' 
          ? `تم إضافة ${points} نقطة بنجاح` 
          : `تم خصم ${points} نقطة بنجاح`
        );
        setAdjustModalOpen(false);
        fetchClients();
        fetchStats();
        if (detailDrawerOpen && selectedClient) {
          fetchClientDetail(selectedClient.ClientID);
        }
      } else {
        const error = await res.json();
        toast.error(error.error || 'فشل في تعديل النقاط');
      }
    } catch (err) {
      toast.error('فشل في تعديل النقاط');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseSale = async () => {
    const invId = parseInt(reverseInvId, 10);
    if (isNaN(invId) || invId <= 0) {
      toast.error('الرجاء إدخال رقم فاتورة صحيح');
      return;
    }

    if (!reverseNotes.trim()) {
      toast.error('الملاحظات مطلوبة');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/loyalty/reverse-sale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          invId,
          invType: reverseInvType,
          notes: reverseNotes.trim()
        })
      });

      if (res.ok) {
        toast.success('تم عكس نقاط الفاتورة بنجاح');
        setReverseModalOpen(false);
        setReverseInvId('');
        setReverseNotes('');
        fetchClients();
        fetchStats();
        if (activeTab === 'ledger') {
          fetchGlobalLedger();
        }
      } else {
        const error = await res.json();
        toast.error(error.error || 'فشل في عكس نقاط الفاتورة');
      }
    } catch (err) {
      toast.error('فشل في عكس نقاط الفاتورة');
    } finally {
      setSubmitting(false);
    }
  };

  const formatPoints = (points: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn').format(points);
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('ar-EG-u-nu-latn', { style: 'currency', currency: 'EGP' }).format(amount);
  };

  const getTierBadge = (tierCode: string | null) => {
    if (!tierCode) {
      return (
        <Badge variant="outline" className="text-muted-foreground border-border">
          غير مفعل
        </Badge>
      );
    }
    
    const colors = tierColors[tierCode] || tierColors['BRONZE'];
    const tier = tiers.find(t => t.TierCode === tierCode);
    
    return (
      <Badge className={`${colors.bg} ${colors.text} ${colors.border} border`}>
        {tier?.TierNameAr || tierCode}
      </Badge>
    );
  };

  return (
    <div className="min-h-full bg-background text-foreground" dir="rtl">
      {/* Header */}
      <div className="border-b border-border bg-background/80 backdrop-blur sticky top-0 z-10">
        <div className="px-4 sm:px-6 py-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-warning-soft to-chart-3/20 
                              border border-warning/30 flex items-center justify-center">
                  <Crown className="w-5 h-5 text-warning" />
                </div>
                <div>
                  <h1 className="text-xl font-bold text-foreground">نقاط العملاء والمستويات</h1>
                  <p className="text-sm text-muted-foreground">رصيد كوينز كل عميل، مستواه، وكل حركة نقاط اتعملت</p>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <a href="/admin/cut-club/member-review"
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 text-xs font-bold text-warning hover:bg-warning/20">
                <Users className="h-4 w-4" aria-hidden="true" />
                مراجعة ربط العضويات
              </a>
              <a href="/admin/cut-club/member-support"
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-muted/60 px-3 text-xs font-bold text-foreground hover:bg-secondary-hover">
                <Users className="h-4 w-4" aria-hidden="true" />
                دعم العضويات
              </a>
              <Button
                variant="outline"
                size="sm"
                onClick={() => { fetchStats(); fetchClients(); }}
                className="border-border hover:bg-muted"
              >
                <RefreshCw className="w-4 h-4 ml-2" />
                تحديث
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setReverseModalOpen(true)}
                className="border-warning/30 text-warning hover:bg-warning/20"
              >
                <RotateCcw className="w-4 h-4 ml-2" />
                عكس نقاط فاتورة
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="px-4 sm:px-6 py-6">
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-4">
          <KpiCard
            title="العملاء المشتركين"
            value={stats?.totalLoyaltyClients || 0}
            icon={<Users className="w-5 h-5 text-info" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="إجمالي النقاط"
            value={formatPoints(stats?.totalPointsBalance || 0)}
            icon={<Coins className="w-5 h-5 text-warning" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="النقاط المكتسبة"
            value={formatPoints(stats?.totalLifetimeEarned || 0)}
            icon={<TrendingUp className="w-5 h-5 text-success" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="التعديلات اليدوية"
            value={formatPoints(stats?.totalLifetimeAdjusted || 0)}
            icon={<TrendingDown className="w-5 h-5 text-warning" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="إجمالي الزيارات"
            value={stats?.totalVisits || 0}
            icon={<History className="w-5 h-5 text-brand" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="إجمالي الإنفاق"
            value={formatCurrency(stats?.totalSpend || 0)}
            icon={<Wallet className="w-5 h-5 text-info" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="نقاط اليوم"
            value={formatPoints(stats?.todayEarnedPoints || 0)}
            icon={<Award className="w-5 h-5 text-warning" />}
            className="bg-card/50 border-border"
          />
          <KpiCard
            title="تعديلات اليوم"
            value={formatPoints(stats?.todayManualAdjustments || 0)}
            icon={<RefreshCw className="w-5 h-5 text-brand" />}
            className="bg-card/50 border-border"
          />
        </div>

        {/* Tier Distribution */}
        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-warning-soft border border-warning/30 rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-warning font-semibold">BRONZE</span>
              <span className="text-2xl font-bold text-warning">{stats?.bronzeCount || 0}</span>
            </div>
          </div>
          <div className="bg-muted-foreground/10 border border-border/30 rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground font-semibold">SILVER</span>
              <span className="text-2xl font-bold text-foreground">{stats?.silverCount || 0}</span>
            </div>
          </div>
          <div className="bg-warning-soft border border-warning/30 rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-warning font-semibold">GOLD</span>
              <span className="text-2xl font-bold text-warning">{stats?.goldCount || 0}</span>
            </div>
          </div>
          <div className="bg-brand-soft border border-brand/30 rounded-lg p-4">
            <div className="flex items-center justify-between">
              <span className="text-brand font-semibold">VIP</span>
              <span className="text-2xl font-bold text-brand">{stats?.vipCount || 0}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="px-4 sm:px-6 pb-6">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="bg-card border border-border mb-4">
            <TabsTrigger value="clients" className="data-[state=active]:bg-muted">
              <Users className="w-4 h-4 ml-2" />
              العملاء
            </TabsTrigger>
            <TabsTrigger value="ledger" className="data-[state=active]:bg-muted">
              <History className="w-4 h-4 ml-2" />
              سجل الحركات
            </TabsTrigger>
          </TabsList>

          <TabsContent value="clients" className="mt-0">
            {/* Search & Filters */}
            <div className="bg-card/50 border border-border rounded-lg p-4 mb-4">
              <div className="flex flex-col md:flex-row gap-4">
                <div className="flex-1 relative">
                  <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    placeholder="بحث بالاسم، رقم الهاتف، أو معرف العميل..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
                    className="pr-10 bg-muted border-border"
                  />
                </div>
                <Select value={selectedTier || 'ALL'} onValueChange={(v) => setSelectedTier(v === 'ALL' ? '' : v)}>
                  <SelectTrigger className="w-full md:w-40 bg-muted border-border">
                    <SelectValue placeholder="المستوى" />
                  </SelectTrigger>
                  <SelectContent className="bg-muted border-border">
                    <SelectItem value="ALL">الكل</SelectItem>
                    <SelectItem value="BRONZE">BRONZE</SelectItem>
                    <SelectItem value="SILVER">SILVER</SelectItem>
                    <SelectItem value="GOLD">GOLD</SelectItem>
                    <SelectItem value="VIP">VIP</SelectItem>
                  </SelectContent>
                </Select>
                <div className="flex items-center gap-2">
                  <Switch
                    id="hasPoints"
                    checked={hasPointsOnly}
                    onCheckedChange={(checked: boolean) => setHasPointsOnly(checked)}
                  />
                  <label htmlFor="hasPoints" className="text-sm text-muted-foreground cursor-pointer">
                    أصحاب النقاط فقط
                  </label>
                </div>
                <div className="flex gap-2">
                  <Button onClick={handleSearch} className="bg-warning hover:bg-warning/90 text-warning-foreground">
                    <Filter className="w-4 h-4 ml-2" />
                    بحث
                  </Button>
                  <Button variant="outline" onClick={handleReset} className="border-border hover:bg-muted">
                    <RefreshCw className="w-4 h-4 ml-2" />
                    إعادة
                  </Button>
                </div>
              </div>
            </div>

            {/* Clients: mobile cards + desktop table (same data/actions). */}
            <div className="bg-card/50 border border-border rounded-lg overflow-hidden">
              <LoyaltyClientCards
                clients={clients}
                loading={loading}
                formatPoints={formatPoints}
                formatCurrency={formatCurrency}
                formatDate={formatDate}
                renderTierBadge={getTierBadge}
                onView={openDetailDrawer}
                onAddPoints={(client) => openAdjustModal(client, 'add')}
                onSubtractPoints={(client) => openAdjustModal(client, 'subtract')}
              />
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">العميل</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">رقم الهاتف</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">المستوى</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">رصيد النقاط</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">النقاط المكتسبة</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">التعديلات</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">الزيارات</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">الإنفاق</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">آخر زيارة</th>
                      <th className="px-4 py-3 text-center text-sm font-medium text-muted-foreground">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {loading ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-8 text-center">
                          <Loader2 className="w-6 h-6 animate-spin mx-auto text-warning" />
                        </td>
                      </tr>
                    ) : clients.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-8 text-center text-muted-foreground">
                          لا يوجد عملاء مطابقين للبحث
                        </td>
                      </tr>
                    ) : (
                      clients.map((client) => (
                        <tr key={client.ClientID} className="hover:bg-muted/30">
                          <td className="px-4 py-3">
                            <div>
                              <div className="font-medium text-foreground">{client.ClientName}</div>
                              <div className="text-xs text-muted-foreground">#{client.ClientID}</div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-sm text-foreground">{client.Phone || '-'}</td>
                          <td className="px-4 py-3">{getTierBadge(client.TierCode)}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold text-warning">
                              {formatPoints(client.PointsBalance)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-sm text-success">
                            {formatPoints(client.LifetimeEarnedPoints)}
                          </td>
                          <td className="px-4 py-3 text-sm text-warning">
                            {formatPoints(client.LifetimeAdjustedPoints)}
                          </td>
                          <td className="px-4 py-3 text-sm text-foreground">{client.TotalVisits}</td>
                          <td className="px-4 py-3 text-sm text-foreground">
                            {formatCurrency(client.TotalSpend)}
                          </td>
                          <td className="px-4 py-3 text-sm text-muted-foreground">
                            {formatDate(client.LastVisitDate)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-center gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openDetailDrawer(client)}
                                className="text-info hover:text-info hover:bg-info/20"
                              >
                                <Eye className="w-4 h-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openAdjustModal(client, 'add')}
                                className="text-success hover:text-success hover:bg-success/20"
                              >
                                <Plus className="w-4 h-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openAdjustModal(client, 'subtract')}
                                disabled={client.PointsBalance <= 0}
                                className="text-destructive hover:text-destructive hover:bg-destructive/20"
                              >
                                <Minus className="w-4 h-4" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between px-4 py-3 border-t border-border">
                  <div className="text-sm text-muted-foreground">
                    صفحة {currentPage} من {totalPages}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                      className="border-border hover:bg-muted"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      disabled={currentPage === totalPages}
                      className="border-border hover:bg-muted"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="ledger" className="mt-0">
            {/* Global Ledger */}
            <div className="bg-card/50 border border-border rounded-lg overflow-hidden">
              {/* Mobile: one card per ledger entry — the 9-column table cannot fit a phone. */}
              <div className="space-y-3 p-3 md:hidden" aria-label="سجل الحركات">
                {ledgerLoading ? (
                  <div className="px-4 py-8 text-center">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto text-warning" />
                  </div>
                ) : globalLedger.length === 0 ? (
                  <div className="px-4 py-8 text-center text-muted-foreground">
                    لا يوجد حركات مسجلة
                  </div>
                ) : (
                  globalLedger.map((entry) => {
                    const typeInfo = movementTypeLabels[entry.MovementType] ||
                      { label: entry.MovementType, color: 'text-muted-foreground' };

                    return (
                      <article
                        key={entry.LedgerID}
                        className="rounded-xl border border-border bg-card/60 p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="break-words font-medium text-foreground">{entry.ClientName}</div>
                            {entry.Phone ? (
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                <bdi dir="ltr" className="tabular-nums">{entry.Phone}</bdi>
                              </div>
                            ) : null}
                            <div className={`mt-1 text-sm ${typeInfo.color}`}>{typeInfo.label}</div>
                          </div>
                          <div className="text-end">
                            <div className={`text-base font-bold ${entry.PointsDelta > 0 ? 'text-success' : 'text-destructive'}`}>
                              <bdi dir="ltr" className="tabular-nums">
                                {entry.PointsDelta > 0 ? '+' : ''}{formatPoints(entry.PointsDelta)}
                              </bdi>
                            </div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              <bdi dir="ltr" className="tabular-nums">#{entry.LedgerID}</bdi>
                            </div>
                          </div>
                        </div>

                        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                          <div className="min-w-0">
                            <dt className="text-xs text-muted-foreground">قبل</dt>
                            <dd className="mt-1 text-muted-foreground">
                              <bdi dir="ltr" className="tabular-nums">{formatPoints(entry.PointsBefore)}</bdi>
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-xs text-muted-foreground">بعد</dt>
                            <dd className="mt-1 text-foreground">
                              <bdi dir="ltr" className="tabular-nums">{formatPoints(entry.PointsAfter)}</bdi>
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-xs text-muted-foreground">الفاتورة</dt>
                            <dd className="mt-1 break-words text-muted-foreground">
                              {entry.SourceInvID ? (
                                <>
                                  <bdi dir="ltr" className="tabular-nums">{entry.SourceInvID}</bdi>
                                  {entry.SourceInvType ? <> {entry.SourceInvType}</> : null}
                                </>
                              ) : '-'}
                            </dd>
                          </div>
                          <div className="min-w-0">
                            <dt className="text-xs text-muted-foreground">التاريخ</dt>
                            <dd className="mt-1 break-words text-muted-foreground">
                              <bdi>{formatDateTime(entry.CreatedAt)}</bdi>
                            </dd>
                          </div>
                          <div className="col-span-2 min-w-0">
                            <dt className="text-xs text-muted-foreground">الملاحظات</dt>
                            <dd className="mt-1 break-words text-muted-foreground">{entry.Notes || '-'}</dd>
                          </div>
                        </dl>
                      </article>
                    );
                  })
                )}
              </div>

              {/* Desktop table, unchanged. */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">#</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">العميل</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">النوع</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">التغيير</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">قبل</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">بعد</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">الفاتورة</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">الملاحظات</th>
                      <th className="px-4 py-3 text-right text-sm font-medium text-muted-foreground">التاريخ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {ledgerLoading ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-8 text-center">
                          <Loader2 className="w-6 h-6 animate-spin mx-auto text-warning" />
                        </td>
                      </tr>
                    ) : globalLedger.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-8 text-center text-muted-foreground">
                          لا يوجد حركات مسجلة
                        </td>
                      </tr>
                    ) : (
                      globalLedger.map((entry) => {
                        const typeInfo = movementTypeLabels[entry.MovementType] || 
                          { label: entry.MovementType, color: 'text-muted-foreground' };
                        
                        return (
                          <tr key={entry.LedgerID} className="hover:bg-muted/30">
                            <td className="px-4 py-3 text-sm text-muted-foreground">{entry.LedgerID}</td>
                            <td className="px-4 py-3">
                              <div>
                                <div className="font-medium text-foreground">{entry.ClientName}</div>
                                <div className="text-xs text-muted-foreground">{entry.Phone}</div>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`text-sm ${typeInfo.color}`}>
                                {typeInfo.label}
                              </span>
                            </td>
                            <td className={`px-4 py-3 font-medium ${
                              entry.PointsDelta > 0 ? 'text-success' : 'text-destructive'
                            }`}>
                              {entry.PointsDelta > 0 ? '+' : ''}{formatPoints(entry.PointsDelta)}
                            </td>
                            <td className="px-4 py-3 text-sm text-muted-foreground">
                              {formatPoints(entry.PointsBefore)}
                            </td>
                            <td className="px-4 py-3 text-sm text-foreground">
                              {formatPoints(entry.PointsAfter)}
                            </td>
                            <td className="px-4 py-3 text-sm text-muted-foreground">
                              {entry.SourceInvID ? (
                                <span>{entry.SourceInvID} {entry.SourceInvType}</span>
                              ) : '-'}
                            </td>
                            <td className="px-4 py-3 text-sm text-muted-foreground max-w-xs truncate">
                              {entry.Notes || '-'}
                            </td>
                            <td className="px-4 py-3 text-sm text-muted-foreground">
                              {formatDateTime(entry.CreatedAt)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {ledgerTotalPages > 1 && (
                <div className="flex items-center justify-between px-4 py-3 border-t border-border">
                  <div className="text-sm text-muted-foreground">
                    صفحة {ledgerPage} من {ledgerTotalPages}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setLedgerPage(p => Math.max(1, p - 1))}
                      disabled={ledgerPage === 1}
                      className="border-border hover:bg-muted"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setLedgerPage(p => Math.min(ledgerTotalPages, p + 1))}
                      disabled={ledgerPage === ledgerTotalPages}
                      className="border-border hover:bg-muted"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* Adjust Points Modal */}
      <Dialog open={adjustModalOpen} onOpenChange={setAdjustModalOpen}>
        <DialogContent className="bg-card border-border text-foreground" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {adjustType === 'add' ? (
                <>
                  <Plus className="w-5 h-5 text-success" />
                  إضافة نقاط
                </>
              ) : (
                <>
                  <Minus className="w-5 h-5 text-destructive" />
                  خصم نقاط
                </>
              )}
            </DialogTitle>
          </DialogHeader>
          {selectedClient && (
            <div className="space-y-4">
              <div className="bg-muted/50 rounded-lg p-4">
                <div className="text-sm text-muted-foreground">العميل</div>
                <div className="font-medium">{selectedClient.ClientName}</div>
                <div className="text-xs text-muted-foreground">#{selectedClient.ClientID}</div>
              </div>
              
              <div className="bg-muted/50 rounded-lg p-4">
                <div className="text-sm text-muted-foreground">الرصيد الحالي</div>
                <div className="text-2xl font-bold text-warning">
                  {formatPoints(selectedClient.PointsBalance)} نقطة
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm text-muted-foreground">نوع العملية</label>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant={adjustType === 'add' ? 'default' : 'outline'}
                    onClick={() => setAdjustType('add')}
                    className={adjustType === 'add' ? 'bg-success hover:bg-success/90' : 'border-border'}
                  >
                    <Plus className="w-4 h-4 ml-2" />
                    إضافة
                  </Button>
                  <Button
                    type="button"
                    variant={adjustType === 'subtract' ? 'default' : 'outline'}
                    onClick={() => setAdjustType('subtract')}
                    className={adjustType === 'subtract' ? 'bg-destructive hover:bg-destructive/90' : 'border-border'}
                  >
                    <Minus className="w-4 h-4 ml-2" />
                    خصم
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm text-muted-foreground">عدد النقاط</label>
                <Input
                  type="number" inputMode="decimal"
                  min="1"
                  value={adjustPoints}
                  onChange={(e) => setAdjustPoints(e.target.value)}
                  placeholder="أدخل عدد النقاط..."
                  className="bg-muted border-border"
                />
              </div>

              <div className="space-y-2">
                <label className="text-sm text-muted-foreground">الملاحظات / السبب</label>
                <Input
                  value={adjustNotes}
                  onChange={(e) => setAdjustNotes(e.target.value)}
                  placeholder="أدخل سبب التعديل..."
                  className="bg-muted border-border"
                />
              </div>

              {adjustType === 'subtract' && (
                <div className="bg-destructive-soft border border-destructive/30 rounded-lg p-3 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-destructive mt-0.5" />
                  <p className="text-sm text-destructive">
                    سيتم خصم {adjustPoints || 0} نقطة من رصيد العميل. 
                    تأكد من صحة العملية قبل التنفيذ.
                  </p>
                </div>
              )}

              <div className="flex gap-2">
                <Button
                  onClick={handleAdjustPoints}
                  disabled={submitting || !adjustPoints || !adjustNotes}
                  className={adjustType === 'add' 
                    ? 'bg-success hover:bg-success/90 flex-1' 
                    : 'bg-destructive hover:bg-destructive/90 flex-1'
                  }
                >
                  {submitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      {adjustType === 'add' ? <Plus className="w-4 h-4 ml-2" /> : <Minus className="w-4 h-4 ml-2" />}
                      تنفيذ
                    </>
                  )}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setAdjustModalOpen(false)}
                  className="border-border hover:bg-muted"
                >
                  إلغاء
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Reverse Sale Modal */}
      <Dialog open={reverseModalOpen} onOpenChange={setReverseModalOpen}>
        <DialogContent className="bg-card border-border text-foreground" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-warning">
              <RotateCcw className="w-5 h-5" />
              عكس نقاط فاتورة
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              هذا الإجراء سيخصم النقاط التي تمت إضافتها من هذه الفاتورة إن وجدت
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">رقم الفاتورة</label>
              <Input
                type="number" inputMode="decimal"
                value={reverseInvId}
                onChange={(e) => setReverseInvId(e.target.value)}
                placeholder="أدخل رقم الفاتورة..."
                className="bg-muted border-border"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">نوع الفاتورة</label>
              <Select value={reverseInvType} onValueChange={setReverseInvType}>
                <SelectTrigger className="bg-muted border-border">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-muted border-border">
                  <SelectItem value="مبيعات">مبيعات</SelectItem>
                  <SelectItem value="مرتجع">مرتجع</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">الملاحظات</label>
              <Input
                value={reverseNotes}
                onChange={(e) => setReverseNotes(e.target.value)}
                placeholder="أدخل سبب عكس النقاط..."
                className="bg-muted border-border"
              />
            </div>

            <div className="bg-warning-soft border border-warning/30 rounded-lg p-3 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-warning mt-0.5" />
              <p className="text-sm text-warning">
                تنبيه: هذا الإجراء لا يمكن التراجع عنه. سيتم تسجيل العملية في سجل الحركات.
                لن يكرر الخصم إذا تم تنفيذه سابقاً.
              </p>
            </div>

            <div className="flex gap-2">
              <Button
                onClick={handleReverseSale}
                disabled={submitting || !reverseInvId || !reverseNotes}
                className="bg-warning hover:bg-warning/90 flex-1"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <RotateCcw className="w-4 h-4 ml-2" />
                    عكس النقاط
                  </>
                )}
              </Button>
              <Button
                variant="outline"
                onClick={() => setReverseModalOpen(false)}
                className="border-border hover:bg-muted"
              >
                إلغاء
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Client Detail Drawer */}
      <Dialog open={detailDrawerOpen} onOpenChange={setDetailDrawerOpen}>
        <DialogContent className="bg-card border-border text-foreground sm:max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserDetailsIcon className="w-5 h-5 text-info" />
              تفاصيل العميل
            </DialogTitle>
          </DialogHeader>
          {selectedClient && clientDetail ? (
            <div className="space-y-6">
              {/* Client Info */}
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-muted/50 rounded-lg p-4">
                  <div className="text-sm text-muted-foreground">الاسم</div>
                  <div className="font-medium text-lg">{clientDetail.client.ClientName}</div>
                </div>
                <div className="bg-muted/50 rounded-lg p-4">
                  <div className="text-sm text-muted-foreground">رقم الهاتف</div>
                  <div className="font-medium">{clientDetail.client.Phone || '-'}</div>
                </div>
              </div>

              {/* Loyalty Info */}
              {clientDetail.loyalty ? (
                <div className="bg-gradient-to-br from-warning-soft to-chart-3/20 border border-warning/20 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Crown className="w-5 h-5 text-warning" />
                      <span className="font-semibold text-warning">CUT CLUB</span>
                    </div>
                    {getTierBadge(clientDetail.loyalty.TierCode)}
                  </div>
                  
                  <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-3 sm:gap-4">
                    <div>
                      <div className="text-sm text-muted-foreground">رصيد النقاط</div>
                      <div className="text-2xl font-bold text-warning">
                        {formatPoints(clientDetail.loyalty.PointsBalance)}
                      </div>
                    </div>
                    <div>
                      <div className="text-sm text-muted-foreground">النقاط المكتسبة</div>
                      <div className="text-xl font-bold text-success">
                        {formatPoints(clientDetail.loyalty.LifetimeEarnedPoints)}
                      </div>
                    </div>
                    <div>
                      <div className="text-sm text-muted-foreground">التعديلات</div>
                      <div className="text-xl font-bold text-warning">
                        {formatPoints(clientDetail.loyalty.LifetimeAdjustedPoints)}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-3 sm:gap-4 mt-4 pt-4 border-t border-border/50">
                    <div>
                      <div className="text-sm text-muted-foreground">عدد الزيارات</div>
                      <div className="font-medium">{clientDetail.loyalty.TotalVisits}</div>
                    </div>
                    <div>
                      <div className="text-sm text-muted-foreground">إجمالي الإنفاق</div>
                      <div className="font-medium">{formatCurrency(clientDetail.loyalty.TotalSpend)}</div>
                    </div>
                    <div>
                      <div className="text-sm text-muted-foreground">آخر زيارة</div>
                      <div className="font-medium">
                        {formatDate(clientDetail.loyalty.LastVisitDate)}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-muted/50 rounded-lg p-8 text-center">
                  <div className="text-muted-foreground mb-2">العميل ليس مشتركاً في CUT CLUB</div>
                  <p className="text-sm text-muted-foreground">
                    سيتم إنشاء حساب ولاء تلقائياً عند أول فاتورة أو أول تعديل يدوي
                  </p>
                </div>
              )}

              {/* Recent Ledger */}
              {clientDetail.recentLedger.length > 0 && (
                <div>
                  <h4 className="text-sm font-medium text-muted-foreground mb-3">آخر الحركات</h4>
                  <div className="bg-muted/30 rounded-lg overflow-x-auto overscroll-x-contain">
                    <table className="w-full min-w-[420px] text-sm">
                      <thead className="bg-muted/50">
                        <tr>
                          <th className="px-3 py-2 text-right text-xs text-muted-foreground">النوع</th>
                          <th className="px-3 py-2 text-right text-xs text-muted-foreground">التغيير</th>
                          <th className="px-3 py-2 text-right text-xs text-muted-foreground">الرصيد</th>
                          <th className="px-3 py-2 text-right text-xs text-muted-foreground">التاريخ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {clientDetail.recentLedger.slice(0, 5).map((entry) => {
                          const typeInfo = movementTypeLabels[entry.MovementType] || 
                            { label: entry.MovementType, color: 'text-muted-foreground' };
                          
                          return (
                            <tr key={entry.LedgerID}>
                              <td className={`px-3 py-2 ${typeInfo.color}`}>
                                {typeInfo.label}
                              </td>
                              <td className={`px-3 py-2 font-medium ${
                                entry.PointsDelta > 0 ? 'text-success' : 'text-destructive'
                              }`}>
                                {entry.PointsDelta > 0 ? '+' : ''}{formatPoints(entry.PointsDelta)}
                              </td>
                              <td className="px-3 py-2 text-muted-foreground">
                                {formatPoints(entry.PointsAfter)}
                              </td>
                              <td className="px-3 py-2 text-muted-foreground text-xs">
                                {formatDate(entry.CreatedAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex gap-2">
                <Button
                  onClick={() => {
                    setDetailDrawerOpen(false);
                    openAdjustModal(selectedClient, 'add');
                  }}
                  className="bg-success hover:bg-success/90 flex-1"
                >
                  <Plus className="w-4 h-4 ml-2" />
                  إضافة نقاط
                </Button>
                <Button
                  onClick={() => {
                    setDetailDrawerOpen(false);
                    openAdjustModal(selectedClient, 'subtract');
                  }}
                  disabled={!clientDetail.loyalty || clientDetail.loyalty.PointsBalance <= 0}
                  className="bg-destructive hover:bg-destructive/90 flex-1"
                >
                  <Minus className="w-4 h-4 ml-2" />
                  خصم نقاط
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-warning" />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Helper icon component
function UserDetailsIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} 
            d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
    </svg>
  );
}
