/**
 * Phase 1 agent tool foundation.
 *
 * Additive and inert: nothing calls this until AGENT_TOOLS_P1 is on and a bot entrypoint passes a
 * request through `executeAgentTool`.
 */
export * from './types';
export * from './featureFlag';
export * from './inputSchema';
export * from './catalog';
export * from './audit';
export * from './sqlSinks';
export * from './sinkConfig';
export * from './pilotScope';
export * from './permissionGate';
export * from './execute';
export { AGENT_TOOL_ROUTE_LOADERS, loadAgentToolRoute } from './routeLoaders';
