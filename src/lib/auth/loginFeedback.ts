/** Public-facing login feedback: never forward arbitrary backend error text. */
export function loginFeedback(status: number, retryAfter: string | null = null): string {
  if (status === 429) {
    const retry = Number(retryAfter);
    return Number.isFinite(retry) && retry > 0 && retry <= 60
      ? 'محاولات دخول كثيرة. حاول مرة تانية بعد ' + Math.ceil(retry) + ' ثانية.'
      : 'محاولات دخول كثيرة. حاول مرة تانية بعد قليل.';
  }
  if (status === 401 || status === 403) return 'تعذر تسجيل الدخول. تأكد من اسم المستخدم وكلمة المرور أو تواصل مع الدعم.';
  if (status === 400 || status === 413 || status === 415) return 'تأكد من كتابة بيانات الدخول بشكل صحيح وحاول مرة تانية.';
  if (status === 404 || status >= 500) return 'خدمة تسجيل الدخول غير متاحة مؤقتًا. حاول مرة تانية أو تواصل مع الدعم.';
  return 'تعذر تسجيل الدخول. حاول مرة تانية أو تواصل مع الدعم.';
}

/** Malformed or HTML responses are not login successes. Do not log their contents. */
export async function readLoginResponse(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.ok || !response.headers.get('content-type')?.toLowerCase().includes('application/json')) return null;
  try {
    const data: unknown = await response.json();
    return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
