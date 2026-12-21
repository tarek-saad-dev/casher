/**
 * Pilot scope: which branches the tool surface is switched on for.
 *
 * `AGENT_TOOLS_P1` is a process-wide flag, so on its own it opens the tool surface to every signed
 * in user of the deployment. This is the fence that makes a pilot a pilot: a comma-separated list of
 * branch ids, checked against the caller's own active branch before any tool runs.
 *
 * Not an authorization control. The gate and the wrapped route still decide what a caller may see;
 * this only narrows who may use the bot while it is being tried.
 *
 * The default is no fence, so behaviour is unchanged until someone sets the variable:
 *   - unset or empty        -> no restriction
 *   - `12`                  -> branch 12 only
 *   - `12, 14`              -> branches 12 and 14
 *   - set but unparseable   -> nothing is allowed (fail closed, and the refusal says why)
 */
import 'server-only';

export const AGENT_TOOL_PILOT_BRANCHES_ENV = 'AGENT_TOOL_PILOT_BRANCH_IDS';

/** `null` means no fence at all. A non-null set, even an empty one, is enforced. */
export function parsePilotBranchIds(raw: string | undefined | null): ReadonlySet<number> | null {
  if (raw === undefined || raw === null) return null;
  const tokens = String(raw)
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token !== '');
  if (tokens.length === 0) return null;
  const ids = new Set<number>();
  for (const token of tokens) {
    const value = Number(token);
    if (Number.isInteger(value) && value > 0) ids.add(value);
  }
  return ids;
}

export function isBranchInPilotScope(
  branchId: number | null,
  allowlist: ReadonlySet<number> | null,
): boolean {
  if (allowlist === null) return true;
  // A session with no active branch cannot be shown to belong to the pilot, so it does not.
  if (branchId === null) return false;
  return allowlist.has(branchId);
}
