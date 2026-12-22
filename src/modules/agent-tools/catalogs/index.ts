/**
 * Scope registry.
 *
 * A bot turn is given one scope: the manager catalog reads across branches, the cashier catalog
 * reads one branch. Names are unique across scopes, so a lookup can be scope-agnostic while the
 * scope still decides what a turn is offered.
 */
import 'server-only';
import { AGENT_TOOL_CATALOG } from '../catalog';
import { AGENT_TOOL_ROUTE_LOADERS } from '../routeLoaders';
import type { AgentToolDefinition, AgentToolRouteModule } from '../types';
import { CASHIER_AGENT_TOOL_CATALOG } from './cashier';
import { CASHIER_AGENT_TOOL_ROUTE_LOADERS } from './cashierLoaders';
import { CASHIER_ADMIN_WRITE_TOOL_CATALOG } from './cashierAdminWrites';
import { CASHIER_ADMIN_WRITE_ROUTE_LOADERS } from './cashierAdminWriteLoaders';
import { CASHIER_REPORT_TOOL_CATALOG } from './cashierReports';
import { CASHIER_REPORT_ROUTE_LOADERS } from './cashierReportLoaders';
import { CASHIER_WRITE_TOOL_CATALOG } from './cashierWrites';
import { CASHIER_WRITE_ROUTE_LOADERS } from './cashierWriteLoaders';
import { SERVICE_ADMIN_TOOL_CATALOG } from './serviceAdmin';
import { SERVICE_ADMIN_ROUTE_LOADERS } from './serviceAdminLoaders';
import { PARTNER_ADMIN_TOOL_CATALOG } from './partnerAdmin';
import { PARTNER_ADMIN_ROUTE_LOADERS } from './partnerAdminLoaders';
import { USER_ADMIN_TOOL_CATALOG } from './userAdmin';
import { USER_ADMIN_ROUTE_LOADERS } from './userAdminLoaders';

export const AGENT_TOOL_SCOPE_NAMES = ['manager', 'cashier', 'cashier_write', 'service_admin'] as const;
export type AgentToolScopeName = (typeof AGENT_TOOL_SCOPE_NAMES)[number];

export const AGENT_TOOL_SCOPES: Readonly<Record<AgentToolScopeName, readonly AgentToolDefinition[]>> = {
  manager: AGENT_TOOL_CATALOG,
  cashier: [...CASHIER_AGENT_TOOL_CATALOG, ...CASHIER_REPORT_TOOL_CATALOG],
  cashier_write: [...CASHIER_WRITE_TOOL_CATALOG, ...CASHIER_ADMIN_WRITE_TOOL_CATALOG],
  // Never offered to an assistant turn: the bridge reaches these only when a token names them.
  service_admin: [
    ...SERVICE_ADMIN_TOOL_CATALOG,
    ...PARTNER_ADMIN_TOOL_CATALOG,
    ...USER_ADMIN_TOOL_CATALOG,
  ],
};

const SCOPE_BY_TOOL_NAME: ReadonlyMap<string, AgentToolScopeName> = new Map(
  AGENT_TOOL_SCOPE_NAMES.flatMap((scope) =>
    AGENT_TOOL_SCOPES[scope].map((tool) => [tool.name, scope] as const),
  ),
);

const ALL_TOOLS_BY_NAME: ReadonlyMap<string, AgentToolDefinition> = new Map(
  AGENT_TOOL_SCOPE_NAMES.flatMap((scope) =>
    AGENT_TOOL_SCOPES[scope].map((tool) => [tool.name, tool] as const),
  ),
);

const ALL_LOADERS: Readonly<Record<string, () => Promise<AgentToolRouteModule>>> = {
  ...AGENT_TOOL_ROUTE_LOADERS,
  ...CASHIER_AGENT_TOOL_ROUTE_LOADERS,
  ...CASHIER_REPORT_ROUTE_LOADERS,
  ...CASHIER_WRITE_ROUTE_LOADERS,
  ...CASHIER_ADMIN_WRITE_ROUTE_LOADERS,
  ...SERVICE_ADMIN_ROUTE_LOADERS,
  ...PARTNER_ADMIN_ROUTE_LOADERS,
  ...USER_ADMIN_ROUTE_LOADERS,
};

/** Scope a tool belongs to, or null when the name is in no catalog. */
export function agentToolScopeOf(name: string): AgentToolScopeName | null {
  return SCOPE_BY_TOOL_NAME.get(name) ?? null;
}

/** Catalog for one scope: what a turn in that scope may call. */
export function agentToolsForScope(scope: AgentToolScopeName): readonly AgentToolDefinition[] {
  return AGENT_TOOL_SCOPES[scope];
}

/** Scope-agnostic lookup, for the executor. Authorization still happens in the gate. */
export function findAnyAgentTool(name: string): AgentToolDefinition | null {
  return ALL_TOOLS_BY_NAME.get(name) ?? null;
}

export async function loadAnyAgentToolRoute(name: string): Promise<AgentToolRouteModule> {
  const loader = ALL_LOADERS[name];
  if (!loader) throw new Error(`No route loader registered for agent tool "${name}"`);
  return loader();
}
