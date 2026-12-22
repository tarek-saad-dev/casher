/**
 * Phase 1 agent tools are inert unless this flag is on. Off by default in every environment.
 */
export const AGENT_TOOLS_P1_FLAG = 'AGENT_TOOLS_P1';

/**
 * The in-POS assistant runs operational writes only when this second flag is on. It is separate
 * from `AGENT_TOOLS_P1` on purpose: turning the assistant back to read-only is one switch, and it
 * does not have to take the read surface with it.
 */
export const AGENT_ASSISTANT_WRITES_FLAG = 'AGENT_ASSISTANT_WRITES';

function isOn(raw: string | undefined): boolean {
  const value = String(raw ?? '').trim().toLowerCase();
  return value === 'true' || value === '1' || value === 'yes' || value === 'on';
}

export function isAgentToolsP1Enabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return isOn(env.AGENT_TOOLS_P1);
}

/** Whether the cashier panel may act, not just read. Off unless explicitly switched on. */
export function isAssistantWritesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isOn(env[AGENT_ASSISTANT_WRITES_FLAG]);
}
