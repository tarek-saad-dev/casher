export type AdminProfileCommand =
  | { action: 'draft'; expectedRevision: number; profile: unknown }
  | { action: 'publish'; expectedRevision: number; reviewed: true }
  | { action: 'unpublish'; expectedRevision: number };

export function parseProfileId(value: string | null): number | null {
  if (!value || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return id <= 2147483647 ? id : null;
}

export function parseAdminProfileCommand(value: unknown): AdminProfileCommand | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const revision = input.expectedRevision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647) return null;
  const action = input.action;
  if (action !== 'draft' && action !== 'publish' && action !== 'unpublish') return null;
  const keys = action === 'draft' ? ['action', 'expectedRevision', 'profile'] : action === 'publish' ? ['action', 'expectedRevision', 'reviewed'] : ['action', 'expectedRevision'];
  if (Object.keys(input).some(key => !keys.includes(key))) return null;
  if (action === 'draft') {
    if (!input.profile || typeof input.profile !== 'object' || Array.isArray(input.profile)) return null;
    return { action, expectedRevision: revision, profile: input.profile };
  }
  if (revision === 0) return null;
  if (action === 'publish') return input.reviewed === true ? { action, expectedRevision: revision, reviewed: true } : null;
  return { action, expectedRevision: revision };
}
