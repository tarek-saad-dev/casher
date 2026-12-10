'use client';

import { useState, useEffect, useRef } from 'react';
import {
  Package, Gift, Plus, Percent, Coins, AlertCircle, Loader2, Trash2
} from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import PremiumCard from '@/components/cut-club/PremiumCard';
import EmptyState from '@/components/cut-club/EmptyState';
import { CardSkeleton } from '@/components/cut-club/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription
} from '@/components/ui/dialog';

interface ApiReward {
  rewardId: number;
  boxItemId: number;
  rewardType: string;
  rewardValue: number;
  probabilityWeight: number;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
}

interface MysteryBox {
  itemId: number;
  code: string;
  nameAr: string;
  nameEn: string;
  priceCoins: number;
  totalOpened: number;
  stockQuantity: number | null;
  unlimitedStock: boolean;
  isActive: boolean;
  rewards: ApiReward[];
}

export default function MysteryBoxesPage() {
  const [boxes, setBoxes] = useState<MysteryBox[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const mutationLock = useRef(false);
  const readSequence = useRef(0);
  const beginMutation = () => {
    if (mutationLock.current || loading || loadError) return false;
    mutationLock.current = true;
    setBusy(true);
    return true;
  };
  const finishMutation = () => { mutationLock.current = false; setBusy(false); };

  const [formData, setFormData] = useState({
    code: '',
    nameAr: '',
    nameEn: '',
    priceCoins: 0,
    stockQuantity: 0,
    unlimitedStock: false,
    isActive: false,
    rewards: [] as { nameAr: string; nameEn: string; probabilityWeight: number; rewardValue: number }[],
  });

  const fetchBoxes = async () => {
    const sequence = ++readSequence.current;
    setLoading(true);
    setLoadError('');
    try {
      const res = await fetch('/api/admin/store/mystery-boxes');
      const data = await res.json();
      if (!res.ok || data?.ok !== true || !Array.isArray(data.boxes) ||
          !data.boxes.every((box: MysteryBox) => box && Number.isInteger(box.itemId) &&
            typeof box.isActive === 'boolean' && Array.isArray(box.rewards))) throw Error('UNCONFIRMED');
      if (sequence === readSequence.current) setBoxes(data.boxes);
    } catch {
      if (sequence === readSequence.current) {
        setBoxes([]);
        setLoadError('تعذر تحميل الصناديق. حدّث القائمة قبل إجراء أي تغيير.');
      }
    } finally {
      if (sequence === readSequence.current) setLoading(false);
    }
  };

  useEffect(() => {
    fetchBoxes();
  }, []);

  const formatNumber = (num: number) => {
    return new Intl.NumberFormat('ar-EG').format(num);
  };

  const getTotalProbability = (rewards: ApiReward[]) => {
    return rewards.reduce((sum, r) => sum + (r.probabilityWeight || 0), 0);
  };

  const getExpectedValue = (rewards: ApiReward[]) => {
    return rewards.reduce((sum, r) => sum + ((r.rewardValue || 0) * (r.probabilityWeight || 0) / 100), 0);
  };

  const boxGradients = [
    'from-blue-500/20 to-cyan-600/20',
    'from-purple-500/20 to-pink-600/20',
    'from-yellow-500/20 to-orange-600/20',
  ];

  const openNewModal = () => {
    if (loading || loadError || mutationLock.current) return;
    setFormData({
      code: '',
      nameAr: '',
      nameEn: '',
      priceCoins: 0,
      stockQuantity: 0,
      unlimitedStock: false,
      isActive: false,
      rewards: [
        { nameAr: '50 نقطة', nameEn: '50 Coins', probabilityWeight: 40, rewardValue: 50 },
        { nameAr: '100 نقطة', nameEn: '100 Coins', probabilityWeight: 30, rewardValue: 100 },
        { nameAr: '200 نقطة', nameEn: '200 Coins', probabilityWeight: 20, rewardValue: 200 },
        { nameAr: '500 نقطة', nameEn: '500 Coins', probabilityWeight: 10, rewardValue: 500 },
      ],
    });
    setError('');
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!isFormValid || !beginMutation()) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/admin/store/mystery-boxes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({...formData,rewards:formData.rewards.map(r=>({...r,nameEn:r.nameEn.trim() || r.nameAr}))}),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true || !Number.isInteger(data.itemId) || data.itemId <= 0) {
        if (res.status === 400 || res.status === 404 || res.status === 409) {
          setError('تعذر إنشاء الصندوق. راجع البيانات والمخزون والتصنيف.');
          return;
        }
        throw Error('UNCONFIRMED');
      }
      setModalOpen(false);
      await fetchBoxes();
    } catch {
      setError('لم يتم تأكيد حفظ الصندوق. أغلق النافذة وحدّث القائمة قبل إعادة المحاولة.');
      setLoadError('نتيجة الحفظ غير مؤكدة. حدّث القائمة أولًا.');
    } finally {
      setSaving(false);
      finishMutation();
    }
  };

  const toggleActive = async (box: MysteryBox) => {
    if ((!box.isActive && !box.unlimitedStock && !(Number(box.stockQuantity) > 0)) || !beginMutation()) return;
    try {
      const res = await fetch(`/api/admin/store/mystery-boxes/${box.itemId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !box.isActive }),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) throw Error('UNCONFIRMED');
      await fetchBoxes();
    } catch {
      setLoadError('لم يتم تأكيد تغيير حالة الصندوق. حدّث القائمة أولًا.');
    } finally { finishMutation(); }
  };

  const handleDelete = async (box: MysteryBox) => {
    if (mutationLock.current || loading || loadError || !box.isActive ||
        !confirm('هل أنت متأكد من إلغاء تنشيط هذا الصندوق؟') || !beginMutation()) return;
    try {
      const res = await fetch(`/api/admin/store/mystery-boxes/${box.itemId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || data?.ok !== true) throw Error('UNCONFIRMED');
      await fetchBoxes();
    } catch {
      setLoadError('لم يتم تأكيد إلغاء التنشيط. حدّث القائمة أولًا.');
    } finally { finishMutation(); }
  };

  const updateReward = (index: number, field: string, value: string | number) => {
    const newRewards = [...formData.rewards];
    newRewards[index] = { ...newRewards[index], [field]: value };
    setFormData({ ...formData, rewards: newRewards });
  };

  const addReward = () => {
    setFormData({
      ...formData,
      rewards: [...formData.rewards, { nameAr: '', nameEn: '', probabilityWeight: 0, rewardValue: 0 }],
    });
  };

  const removeReward = (index: number) => {
    setFormData({
      ...formData,
      rewards: formData.rewards.filter((_, i) => i !== index),
    });
  };

  const totalFormProb = formData.rewards.reduce((s, r) => s + (Number(r.probabilityWeight) || 0), 0);
  const isFormProbValid = totalFormProb === 100 && formData.rewards.every(r=>Number.isInteger(r.probabilityWeight) && r.probabilityWeight>0 && r.probabilityWeight<=100);
  const isStockValid = Number.isInteger(formData.stockQuantity) && formData.stockQuantity>=0 && formData.stockQuantity<=2147483647 &&
    (formData.unlimitedStock ? formData.stockQuantity===0 : !formData.isActive || formData.stockQuantity>0);

  const validText = (v: string, max: number) => v.trim().length>0 && v.length<=max;
  const validMoney = (v: number) => Number.isFinite(v) && v>=0 && v<=99999999.99 && Math.abs(v*100-Math.round(v*100))<0.00001;
  const isFormValid = isFormProbValid && isStockValid && validText(formData.code,50) &&
    validText(formData.nameAr,200) && validText(formData.nameEn,200) && validMoney(formData.priceCoins) &&
    formData.rewards.length<=100 && formData.rewards.every(r=>validText(r.nameAr,200) &&
      validText(r.nameEn.trim()||r.nameAr,200) && validMoney(r.rewardValue));

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white">
      <PageHeader
        icon={Package}
        title="صناديق الغموض"
        description="إدارة الصناديق واحتمالات المكافآت"
        gradient="from-pink-500/20 to-purple-600/20"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy || loading || modalOpen} onClick={()=>{if(!mutationLock.current)void fetchBoxes();}}>تحديث الصناديق</Button>
            <Button disabled={busy || loading || !!loadError} onClick={openNewModal} className="bg-yellow-500 hover:bg-yellow-600 text-black font-semibold">
              <Plus className="w-4 h-4 ml-2" />
              صندوق جديد
            </Button>
          </div>
        }
      />

      <div className="px-4 sm:px-6 py-6 space-y-6">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {Array.from({ length: 3 }).map((_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : loadError ? (
          <p role="alert" className="rounded-lg border border-red-500/30 p-4 text-red-400">{loadError}</p>
        ) : boxes.length === 0 ? (
          <EmptyState
            icon={Gift}
            title="لا توجد صناديق"
            description="لم يتم إنشاء أي صناديق غموض بعد"
            actionLabel="إنشاء صندوق جديد"
            onAction={openNewModal}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {boxes.map((box, index) => {
              const totalProb = getTotalProbability(box.rewards);
              const expectedValue = getExpectedValue(box.rewards);
              const isProbabilityValid = Math.round(totalProb) === 100;

              return (
                <PremiumCard key={box.itemId} className="relative overflow-hidden">
                  <div className={`absolute inset-0 bg-gradient-to-br ${boxGradients[index % 3]} opacity-20`} />

                  <div className="relative space-y-4">
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-3">
                        <div className={`flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br ${boxGradients[index % 3]} border border-zinc-700`}>
                          <Gift className="h-6 w-6 text-yellow-500" />
                        </div>
                        <div>
                          <h3 className="text-lg font-bold text-white">{box.nameAr}</h3>
                          <p className="text-sm text-zinc-400">{box.nameEn}</p>
                          <p className="text-xs text-zinc-500">{box.code}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy || !box.isActive}
                          aria-label={'إلغاء تنشيط '+box.nameAr}
                          onClick={() => handleDelete(box)}
                          className="text-red-400 hover:bg-red-400/10"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-3 rounded-lg bg-zinc-800/50 border border-zinc-700">
                      <div>
                        <p className="text-xs text-zinc-400">السعر</p>
                        <p className="text-xl font-bold text-yellow-400">
                          {formatNumber(box.priceCoins)}
                        </p>
                      </div>
                      <div className="text-left">
                        <p className="text-xs text-zinc-400">تم الفتح</p>
                        <p className="text-xl font-bold text-white">
                          {formatNumber(box.totalOpened)}
                        </p>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <Label className="text-sm text-zinc-400">المكافآت والاحتمالات</Label>
                        {!isProbabilityValid && (
                          <Badge className="bg-red-500/20 text-red-400 border-red-500/30">
                            <AlertCircle className="h-3 w-3 ml-1" />
                            خطأ في النسب
                          </Badge>
                        )}
                      </div>
                      <div className="space-y-2">
                        {box.rewards.map((reward) => (
                          <div
                            key={reward.rewardId}
                            className="flex items-center gap-3 p-3 rounded-lg bg-zinc-800/50 border border-zinc-700"
                          >
                            <div className="flex-1">
                              <p className="text-sm font-medium text-white">
                                {reward.nameAr}
                              </p>
                              <div className="flex items-center gap-2 mt-1">
                                <div className="flex items-center gap-1 text-xs text-yellow-400">
                                  <Coins className="h-3 w-3" />
                                  {formatNumber(reward.rewardValue)}
                                </div>
                                <div className="flex items-center gap-1 text-xs text-purple-400">
                                  <Percent className="h-3 w-3" />
                                  {reward.probabilityWeight}%
                                </div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="pt-3 border-t border-zinc-800">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-zinc-400">إجمالي الاحتمالات:</span>
                        <span className={`font-bold ${isProbabilityValid ? 'text-green-400' : 'text-red-400'}`}>
                          {Math.round(totalProb)}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm mt-2">
                        <span className="text-zinc-400">القيمة المتوقعة:</span>
                        <span className="font-bold text-yellow-400">
                          {formatNumber(Math.round(expectedValue))} نقطة
                        </span>
                      </div>
                    </div>

                    <div className="h-3 bg-zinc-800 rounded-full overflow-hidden">
                      <div className="h-full flex">
                        {box.rewards.map((reward, idx) => (
                          <div
                            key={reward.rewardId}
                            className={`${
                              idx === 0 ? 'bg-blue-500' :
                              idx === 1 ? 'bg-purple-500' :
                              idx === 2 ? 'bg-yellow-500' : 'bg-pink-500'
                            }`}
                            style={{ width: `${reward.probabilityWeight}%` }}
                          />
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-3 rounded-lg bg-zinc-800/50 border border-zinc-700">
                      <div>
                        <Label className="text-sm">الحالة</Label>
                        <p className="text-xs text-zinc-400">
                          {box.isActive ? 'نشط' : 'غير نشط'}
                        </p>
                        <p className="text-xs text-zinc-400">المخزون: {box.unlimitedStock ? 'غير محدود' : formatNumber(box.stockQuantity ?? 0)}</p>
                      </div>
                      <Switch aria-label={'حالة '+box.nameAr} checked={box.isActive}
                        disabled={busy || (!box.isActive && !box.unlimitedStock && !(Number(box.stockQuantity)>0))}
                        onCheckedChange={() => toggleActive(box)} />
                    </div>
                  </div>
                </PremiumCard>
              );
            })}
          </div>
        )}
      </div>

      <Dialog open={modalOpen} onOpenChange={open=>{if(!mutationLock.current)setModalOpen(open);}}>
        <DialogContent className="bg-zinc-900 border-zinc-800 text-white max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">صندوق غموض جديد</DialogTitle>
            <DialogDescription className="text-zinc-400">
              إنشاء صندوق غموض جديد مع احتمالات المكافآت
            </DialogDescription>
          </DialogHeader>

          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-sm">
              {error}
            </div>
          )}

          <div className="space-y-4 py-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الكود</Label>
                <Input value={formData.code} onChange={(e) => setFormData({ ...formData, code: e.target.value })} placeholder="BOX-001" className="bg-zinc-800 border-zinc-700" />
              </div>
              <div className="space-y-2">
                <Label>السعر (نقاط)</Label>
                <Input type="number" value={formData.priceCoins} onChange={(e) => setFormData({ ...formData, priceCoins: parseFloat(e.target.value) || 0 })} placeholder="100" className="bg-zinc-800 border-zinc-700" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>الاسم بالعربية</Label>
                <Input value={formData.nameAr} onChange={(e) => setFormData({ ...formData, nameAr: e.target.value })} placeholder="صندوق المبتدئين" className="bg-zinc-800 border-zinc-700" />
              </div>
              <div className="space-y-2">
                <Label>الاسم بالإنجليزية</Label>
                <Input value={formData.nameEn} onChange={(e) => setFormData({ ...formData, nameEn: e.target.value })} placeholder="Starter Box" className="bg-zinc-800 border-zinc-700" />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>مخزون غير محدود</Label>
                <Switch aria-label="مخزون غير محدود" checked={formData.unlimitedStock} onCheckedChange={(v)=>setFormData({...formData,unlimitedStock:v,stockQuantity:0})} />
              </div>
              {!formData.unlimitedStock && <>
                <Label htmlFor="box-stock-quantity">الكمية المتاحة</Label>
                <Input id="box-stock-quantity" type="number" min={0} max={2147483647} step={1} value={formData.stockQuantity}
                  onChange={e=>setFormData({...formData,stockQuantity:Number(e.target.value)})} className="bg-zinc-800 border-zinc-700" />
              </>}
              {!isStockValid && <p role="alert" className="text-sm text-red-400">حدد كمية صحيحة أكبر من صفر لتفعيل الصندوق المحدود، أو احفظه غير نشط.</p>}
              <p className="text-xs text-zinc-400">الصندوق الجديد غير نشط افتراضيًا. اختر المخزون غير المحدود فقط إذا كان مقصودًا.</p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>المكافآت</Label>
                <span className={`text-xs font-bold ${isFormProbValid ? 'text-green-400' : 'text-red-400'}`}>
                  المجموع: {totalFormProb}%
                </span>
              </div>
              <div className="space-y-2">
                {formData.rewards.map((reward, idx) => (
                  <div key={idx} className="grid grid-cols-5 gap-2 items-end">
                    <div className="col-span-2">
                      <Input value={reward.nameAr} onChange={(e) => updateReward(idx, 'nameAr', e.target.value)} placeholder="الاسم" className="bg-zinc-800 border-zinc-700 text-sm" />
                    </div>
                    <div>
                      <Input type="number" value={reward.rewardValue} onChange={(e) => updateReward(idx, 'rewardValue', parseFloat(e.target.value) || 0)} placeholder="القيمة" className="bg-zinc-800 border-zinc-700 text-sm" />
                    </div>
                    <div>
                      <Input type="number" value={reward.probabilityWeight} onChange={(e) => updateReward(idx, 'probabilityWeight', parseFloat(e.target.value) || 0)} placeholder="%" className="bg-zinc-800 border-zinc-700 text-sm" />
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => removeReward(idx)} className="text-red-400 hover:bg-red-400/10 h-10">
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
              </div>
              <Button variant="outline" size="sm" onClick={addReward} className="w-full border-zinc-700 hover:bg-zinc-800 text-zinc-400">
                <Plus className="w-4 h-4 ml-2" />
                إضافة مكافأة
              </Button>
            </div>

            <div className="flex items-center justify-between p-4 rounded-lg bg-zinc-800/50 border border-zinc-700">
              <div>
                <Label>نشط</Label>
                <p className="text-xs text-zinc-400">متاح للشراء</p>
              </div>
              <Switch aria-label="تفعيل الصندوق الجديد" checked={formData.isActive} onCheckedChange={(v) => setFormData({ ...formData, isActive: v })} />
            </div>

            <div className="flex gap-3 pt-2">
              <Button onClick={handleSave} disabled={busy || loading || !!loadError || !isFormValid} className="flex-1 bg-yellow-500 hover:bg-yellow-600 text-black font-semibold">
                {saving ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
                إنشاء الصندوق
              </Button>
              <Button variant="outline" className="flex-1 border-zinc-700 hover:bg-zinc-800" disabled={busy} onClick={() => setModalOpen(false)}>
                إلغاء
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
