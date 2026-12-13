import { describe, expect, it } from 'vitest';
import { loginFeedback, readLoginResponse } from './loginFeedback';

describe('login experience feedback', () => {
  it('uses consistent credential/access feedback without backend details', () => {
    expect(loginFeedback(401)).toBe(loginFeedback(403));
    expect(loginFeedback(401)).toContain('اسم المستخدم');
  });
  it('shows a bounded retry hint only for a valid short delay', () => {
    expect(loginFeedback(429, '12')).toContain('12 ثانية');
    for (const value of [null, 'NaN', '-2', '99999', 'Infinity']) {
      expect(loginFeedback(429, value)).toContain('بعد قليل');
    }
  });
  it('keeps technical failures user-actionable', () => {
    for (const status of [404, 500, 503]) expect(loginFeedback(status)).toContain('غير متاحة مؤقتًا');
  });
  it('accepts only successful JSON object responses', async () => {
    expect(await readLoginResponse(Response.json({ UserID: 1 }))).toEqual({ UserID: 1 });
    expect(await readLoginResponse(Response.json({ error: 'internal' }, { status: 500 }))).toBeNull();
    expect(await readLoginResponse(new Response('<html>proxy error</html>'))).toBeNull();
    expect(await readLoginResponse(Response.json([]))).toBeNull();
    expect(await readLoginResponse(new Response('{', { headers: { 'content-type': 'application/json' } }))).toBeNull();
  });
});
