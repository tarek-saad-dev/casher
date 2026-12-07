'use client';

import { useRef, useState } from 'react';
import { Eye, EyeOff, Loader2, LogIn } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { loginFeedback, readLoginResponse } from '@/lib/auth/loginFeedback';

interface LoginFormProps {
  onSuccess: (user: {
    UserID: number;
    UserName: string;
    UserLevel: string;
    ShiftID?: number | null;
    redirectTo?: string;
    skipShiftPrompt?: boolean;
  }) => void | Promise<void>;
}

export default function LoginForm({ onSuccess }: LoginFormProps) {
  const [loginName, setLoginName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const submitting = useRef(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    setError('');
    if (!loginName.trim() || !password.trim()) {
      setError('يجب إدخال اسم المستخدم وكلمة المرور');
      return;
    }

    submitting.current = true;
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loginName: loginName.trim(), password: password.trim() }),
      });

      const data = await readLoginResponse(res);
      if (!res.ok) {
        setError(loginFeedback(res.status, res.headers.get('retry-after')));
        return;
      }
      if (!data || typeof data.UserID !== 'number' || typeof data.UserName !== 'string' || typeof data.UserLevel !== 'string') {
        setError('تعذر تأكيد تسجيل الدخول. حاول مرة تانية أو تواصل مع الدعم.');
        return;
      }
      try {
        await onSuccess(data as Parameters<LoginFormProps['onSuccess']>[0]);
      } catch {
        setError('تم إرسال بيانات الدخول، لكن تعذر فتح مساحة العمل. أعد المحاولة أو تواصل مع الدعم.');
      }
    } catch {
      setError('تعذر الاتصال بالخادم. تأكد من الإنترنت وحاول مرة تانية.');
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  return (
    <div className="w-full max-w-[400px] mx-auto">
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
        {/* Brand header (Deep Plum, on-dark treatment) */}
        <div className="bg-brand-deep px-5 pt-7 pb-6 text-center sm:px-8 sm:pt-8">
          <div className="mx-auto mb-3 flex size-16 items-center justify-center rounded-xl bg-card shadow-sm">
            <img
              src="/cutsalon.png"
              alt="Cut Salon"
              className="size-12 object-contain"
            />
          </div>
          <h1 className="text-xl font-bold text-brand-foreground">
            Cut Salon System
          </h1>
          <p className="mt-1 text-sm text-brand-foreground/80">نظام إدارة الصالون</p>
        </div>

        {/* Form */}
        <form
          onSubmit={handleSubmit}
          className="space-y-5 px-5 py-6 sm:px-8 sm:py-7"
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="loginName" className="text-sm font-semibold text-foreground">
                اسم المستخدم
              </Label>
              <Input
                id="loginName"
                type="text"
                autoComplete="username"
                autoFocus
                disabled={loading}
                value={loginName}
                onChange={(e) => setLoginName(e.target.value)}
                placeholder="أدخل اسم المستخدم"
                className="h-11 w-full rounded-lg bg-card text-base"
                dir="ltr"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password" className="text-sm font-semibold text-foreground">
                كلمة المرور
              </Label>
              <div className="relative" dir="ltr">
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  disabled={loading}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="أدخل كلمة المرور"
                  className="h-11 w-full rounded-lg bg-card pr-12 text-base"
                  dir="ltr"
                />
                <button
                  type="button"
                  aria-label="إظهار كلمة المرور"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(value => !value)}
                  disabled={loading}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  {showPassword ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
                </button>
              </div>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-destructive/20 bg-destructive-soft p-3 text-center text-sm leading-relaxed text-destructive"
            >
              {error}
            </div>
          )}

          <Button
            type="submit"
            size="xl"
            className="w-full font-bold"
            disabled={loading}
            aria-busy={loading || undefined}
          >
            {loading ? (
              <>
                <Loader2 className="size-5 animate-spin" aria-hidden />
                جاري الدخول...
              </>
            ) : (
              <>
                <LogIn className="size-5" aria-hidden />
                تسجيل الدخول
              </>
            )}
          </Button>

          <div className="text-center">
            <button
              type="button"
              aria-expanded={showHelp}
              aria-controls="login-help"
              className="min-h-11 text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setShowHelp(value => !value)}
            >
              نسيت بيانات الدخول؟
            </button>
            <div id="login-help" hidden={!showHelp} className="rounded-lg border border-border bg-background p-3 text-start text-sm leading-relaxed text-muted-foreground">
              لو أنت موظف، تواصل مع مدير نشاطك لاستعادة حسابك. لو أنت صاحب النشاط، استخدم قناة الدعم الرسمية اللي بتتعامل معاها. الاسترجاع الذاتي لحساب صاحب النشاط غير متاح حاليًا. متشاركش كلمة المرور أو رمز التحقق مع أي شخص.
            </div>
          </div>
        </form>
      </div>

      <p className="mt-5 px-4 text-center text-xs text-muted-foreground">
        عندك صالون أو بيزنس جديد؟{' '}
        <a href="/start" className="font-bold text-primary underline underline-offset-4 hover:text-primary/80">
          ابدأ تجربة DRVOERP مجانًا
        </a>
      </p>
    </div>
  );
}
