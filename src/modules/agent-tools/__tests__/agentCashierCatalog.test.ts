import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_TOOL_CATALOG } from '../catalog';
import { CASHIER_AGENT_TOOL_CATALOG } from '../catalogs/cashier';
import { CASHIER_AGENT_TOOL_ROUTE_LOADERS } from '../catalogs/cashierLoaders';
import { agentToolScopeOf, agentToolsForScope, findAnyAgentTool } from '../catalogs';

const repoRoot = process.cwd();

function moduleToFile(routeModule: string): string {
  return path.join(repoRoot, `${routeModule.replace(/^@\//, 'src/')}.ts`);
}

describe('cashier agent tool catalog', () => {
  it('holds the 20 cashier tools with unique names', () => {
    expect(CASHIER_AGENT_TOOL_CATALOG).toHaveLength(20);
    const names = CASHIER_AGENT_TOOL_CATALOG.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('never reuses a manager tool name', () => {
    const manager = new Set(AGENT_TOOL_CATALOG.map((tool) => tool.name));
    for (const tool of CASHIER_AGENT_TOOL_CATALOG) {
      expect(manager.has(tool.name), `${tool.name} collides with the manager scope`).toBe(false);
    }
  });

  it('is read-only, GET-only, and every tool declares its checks', () => {
    for (const tool of CASHIER_AGENT_TOOL_CATALOG) {
      expect(tool.method).toBe('GET');
      expect(tool.risk).toBe('read');
      expect(tool.checks.length).toBeGreaterThan(0);
    }
  });

  it('never ships a tool without a route file that exports GET', () => {
    for (const tool of CASHIER_AGENT_TOOL_CATALOG) {
      const file = moduleToFile(tool.routeModule);
      expect(existsSync(file), `${tool.name}: missing ${file}`).toBe(true);
      expect(readFileSync(file, 'utf8'), `${tool.name}: ${tool.routeModule} has no GET export`).toMatch(
        /export\s+async\s+function\s+GET/,
      );
    }
  });

  it('keeps routePath and routeModule describing the same file', () => {
    for (const tool of CASHIER_AGENT_TOOL_CATALOG) {
      const fromPath = path.join(repoRoot, 'src/app', `${tool.routePath.replace(/^\//, '')}/route.ts`);
      expect(moduleToFile(tool.routeModule)).toBe(fromPath);
    }
  });

  it('has a loader for every tool and nothing extra', () => {
    expect(Object.keys(CASHIER_AGENT_TOOL_ROUTE_LOADERS).sort()).toEqual(
      CASHIER_AGENT_TOOL_CATALOG.map((tool) => tool.name).sort(),
    );
  });

  it('declares the inputs each route actually needs', () => {
    const byName = new Map(CASHIER_AGENT_TOOL_CATALOG.map((tool) => [tool.name, tool]));
    const requiredOf = (name: string) =>
      (byName.get(name)?.query ?? []).filter((field) => field.required).map((field) => field.name);
    expect(requiredOf('cashier_customer_lookup')).toEqual(['phone']);
    expect(requiredOf('cashier_client_inventory')).toEqual(['clientId']);
    expect(requiredOf('cashier_shift_summary')).toEqual(['id']);
    expect(requiredOf('cashier_branch_active')).toEqual([]);
  });

  it('resolves both scopes through the registry', () => {
    expect(agentToolsForScope('cashier')).toBe(CASHIER_AGENT_TOOL_CATALOG);
    expect(agentToolsForScope('manager')).toBe(AGENT_TOOL_CATALOG);
    for (const tool of CASHIER_AGENT_TOOL_CATALOG) {
      expect(agentToolScopeOf(tool.name)).toBe('cashier');
      expect(findAnyAgentTool(tool.name)?.name).toBe(tool.name);
    }
    for (const tool of AGENT_TOOL_CATALOG) {
      expect(agentToolScopeOf(tool.name)).toBe('manager');
      expect(findAnyAgentTool(tool.name)?.name).toBe(tool.name);
    }
    expect(findAnyAgentTool('does_not_exist')).toBeNull();
    expect(agentToolScopeOf('does_not_exist')).toBeNull();
  });
});

describe('cashier catalog matches the routes it wraps', () => {
  it('declares the attendance date as required, because the route refuses without it', () => {
    const attendance = CASHIER_AGENT_TOOL_CATALOG.find((tool) => tool.name === 'cashier_team_attendance');
    expect(attendance).toBeDefined();
    const date = attendance?.query.find((field) => field.name === 'date');
    expect(date?.required).toBe(true);
  });
});
