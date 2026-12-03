'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function EmployeePortalLogin() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const res = await fetch('/api/employee-portal/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة أو الحساب غير مفعّل');
      router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر تسجيل الدخول'); }
    finally { setBusy(false); }
  }
  return (
    <main dir="rtl" className="flex-1 bg-background flex items-center justify-center p-5 text-foreground">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl border border-border bg-card p-7 space-y-5">
        <div className="text-sm font-bold text-warning">CUT SALON · بوابة الموظفين</div>
        <h1 className="text-2xl font-bold">حسابك الشخصي</h1>
        <p className="text-muted-foreground text-sm">تابع مستحقاتك وعمولاتك والسلف والخصومات</p>
        <label className="block text-sm">اسم المستخدم<input required autoComplete="username" maxLength={100} value={username}
          onChange={e => setUsername(e.target.value)} className="mt-2 w-full rounded-xl bg-background border border-border p-3" /></label>
        <label className="block text-sm">كلمة المرور<input required type="password" autoComplete="current-password" value={password}
          onChange={e => setPassword(e.target.value)} className="mt-2 w-full rounded-xl bg-background border border-border p-3" /></label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button disabled={busy} className="w-full rounded-xl bg-primary py-3 text-primary-foreground font-bold disabled:opacity-50">
          {busy ? 'جاري التحقق...' : 'تسجيل الدخول'}
        </button>
      </form>
    </main>
  );
}
