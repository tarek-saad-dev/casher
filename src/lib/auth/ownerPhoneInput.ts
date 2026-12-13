export function normalizePhone(raw: string) {
  if (!/^[+\d\s().-]+$/.test(raw) || raw.length > 32) return null;
  const digits = raw.replace(/\D/g, '');
  const normalized = /^01[0125]\d{8}$/.test(digits) ? '2' + digits : digits.startsWith('0020') ? digits.slice(2) : digits;
  return /^201[0125]\d{8}$/.test(normalized) ? normalized : null;
}
