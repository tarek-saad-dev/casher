/**
 * One shape for Egyptian mobile numbers on customer records: the local form 01XXXXXXXXX.
 *
 * Owner rule (Tarek 2026-12-26): a customer has one profile per number. The booking page
 * used to save the number as typed, so the same mobile ended up twice in TblClient, once as
 * 01XXXXXXXXX and once with the country code (20 / +20 / 0020). The country-code form is
 * never stored again; every create and lookup goes through toLocalEgyptMobile.
 *
 * Accepted inputs (spaces, dashes, brackets, dots, RTL marks and Arabic digits are ignored):
 *   01XXXXXXXXX, 1XXXXXXXXX, 201XXXXXXXXX, +201XXXXXXXXX, 00201XXXXXXXXX, 2001XXXXXXXXX, +2001XXXXXXXXX
 * where the second digit is 0, 1, 2 or 5. Anything else returns null (not an Egyptian mobile).
 */
const ARABIC_INDIC = /[٠-٩]/g;
const PERSIAN = /[۰-۹]/g;

export function egyptMobileDigits(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  return String(raw)
    .replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(PERSIAN, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '');
}

export function toLocalEgyptMobile(raw: unknown): string | null {
  let d = egyptMobileDigits(raw);
  if (!d || d.length > 16) return null;
  if (d.startsWith('00')) d = d.slice(2);
  let m: RegExpMatchArray | null;
  if ((m = d.match(/^0(1[0125]\d{8})$/))) return `0${m[1]}`;
  if ((m = d.match(/^20(1[0125]\d{8})$/))) return `0${m[1]}`;
  if ((m = d.match(/^200(1[0125]\d{8})$/))) return `0${m[1]}`;
  if ((m = d.match(/^(1[0125]\d{8})$/))) return `0${m[1]}`;
  return null;
}

/** Every stored spelling of the same mobile that older code may have saved, local form first. */
export function storedEgyptMobileVariants(local: string): string[] {
  const m = /^0(1[0125]\d{8})$/.exec(local);
  if (!m) return [local];
  const n = m[1];
  return [`0${n}`, `20${n}`, `+20${n}`, `0020${n}`, `200${n}`, `+200${n}`, n, `+20 ${n}`];
}
