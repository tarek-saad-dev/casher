/**
 * Phase 1 agent tools are inert unless this flag is on. Off by default in every environment.
 */
export const AGENT_TOOLS_P1_FLAG = 'AGENT_TOOLS_P1';

export function isAgentToolsP1Enabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = String(env.AGENT_TOOLS_P1 ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}
