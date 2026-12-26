/**
 * Shared planning for the duplicate-phone merge (owner request, Tarek 2026-12-26).
 * The report (dry run) and the apply script both build the plan with this file, so the
 * numbers Tarek approves are the numbers that get merged.
 *
 * Rule: customers in the same tenant whose Mobile is the same Egyptian mobile once written
 * normally (01XXXXXXXXX) are one person. The profile already saved as 01XXXXXXXXX is kept;
 * every other spelling (20..., +20..., 0020...) is merged into it and its Mobile is retired.
 */
import { toLocalEgyptMobile } from '../../src/lib/phone/egyptMobile';

export type ClientRow = { ClientID: number; Tenant: string; Name: string | null; Mobile: string; ReferralCode: string | null };
export type Group = { tenant: string; local: string; keeper: ClientRow | null; members: ClientRow[] };

export const isLocalForm = (mobile: string) => /^01[0125]\d{8}$/.test(mobile.trim());

export function formOf(mobile: string): string {
  const m = mobile.trim();
  if (isLocalForm(m)) return 'local 01…';
  if (/^201[0125]\d{8}$/.test(m)) return '20…';
  if (/^\+201[0125]\d{8}$/.test(m)) return '+20…';
  if (/^00201[0125]\d{8}$/.test(m)) return '0020…';
  if (/^1[0125]\d{8}$/.test(m)) return 'no leading 0';
  if (/^\+?2001[0125]\d{8}$/.test(m)) return '20 + 01…';
  return 'other spelling (spaces, dashes, Arabic digits)';
}

export const normName = (n: string | null) => String(n ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function buildGroups(rows: ClientRow[]) {
  const byKey = new Map<string, ClientRow[]>();
  const notMobile: ClientRow[] = [];
  for (const r of rows) {
    const local = toLocalEgyptMobile(r.Mobile);
    if (!local) { notMobile.push(r); continue; }
    const key = `${r.Tenant}|${local}`;
    const list = byKey.get(key) ?? [];
    list.push(r);
    byKey.set(key, list);
  }
  const mergeGroups: Group[] = [];   // exactly one profile already 01…, plus other spellings: merge into it
  const sameLocalTwice: Group[] = []; // two or more profiles saved with the very same 01… (not this bug)
  const noLocalGroups: Group[] = [];  // several spellings, none saved as 01…
  const renameOnly: ClientRow[] = []; // one profile only, saved with the country code: just rewrite its Mobile
  for (const [key, members] of byKey) {
    const [tenant, local] = key.split('|');
    const locals = members.filter((m) => isLocalForm(m.Mobile));
    if (members.length === 1) { if (!locals.length) renameOnly.push(members[0]); continue; }
    if (locals.length === 1) mergeGroups.push({ tenant, local, keeper: locals[0], members });
    else if (locals.length > 1) sameLocalTwice.push({ tenant, local, keeper: null, members });
    else noLocalGroups.push({ tenant, local, keeper: null, members });
  }
  return { mergeGroups, sameLocalTwice, noLocalGroups, renameOnly, notMobile };
}
