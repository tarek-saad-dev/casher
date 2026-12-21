import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_TOOL_CATALOG, AGENT_TOOL_BY_NAME, findAgentTool } from '../catalog';
import { AGENT_TOOL_ROUTE_LOADERS } from '../routeLoaders';
import { MAX_AGENT_TOOL_CALLS_PER_TURN } from '../types';

const repoRoot = process.cwd();

function moduleToFile(routeModule: string): string {
  const withoutAlias = routeModule.replace(/^@\//, 'src/');
  return path.join(repoRoot, `${withoutAlias}.ts`);
}

describe('agent tool catalog (Phase 1)', () => {
  it('holds exactly the 20 manager read tools', () => {
    expect(AGENT_TOOL_CATALOG).toHaveLength(20);
  });

  it('has unique names and a working lookup', () => {
    const names = AGENT_TOOL_CATALOG.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(findAgentTool(name)?.name).toBe(name);
      expect(AGENT_TOOL_BY_NAME.get(name)?.name).toBe(name);
    }
    expect(findAgentTool('does_not_exist')).toBeNull();
  });

  it('is read-only and GET-only', () => {
    for (const tool of AGENT_TOOL_CATALOG) {
      expect(tool.method).toBe('GET');
      expect(tool.risk).toBe('read');
      expect(tool.checks.length).toBeGreaterThan(0);
    }
  });

  it('never ships a tool without a route file that exports GET', () => {
    for (const tool of AGENT_TOOL_CATALOG) {
      const file = moduleToFile(tool.routeModule);
      expect(existsSync(file), `${tool.name}: missing ${file}`).toBe(true);
      const source = readFileSync(file, 'utf8');
      expect(source, `${tool.name}: ${tool.routeModule} has no GET export`).toMatch(
        /export\s+async\s+function\s+GET/,
      );
    }
  });

  it('keeps routePath and routeModule describing the same file', () => {
    for (const tool of AGENT_TOOL_CATALOG) {
      const fromPath = path.join(repoRoot, 'src/app', `${tool.routePath.replace(/^\//, '')}/route.ts`);
      expect(moduleToFile(tool.routeModule)).toBe(fromPath);
    }
  });

  it('declares path parameters only where the route has them', () => {
    for (const tool of AGENT_TOOL_CATALOG) {
      const placeholders = [...tool.routePath.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
      expect(tool.pathParams.map((field) => field.name)).toEqual(placeholders);
    }
  });

  it('has a route loader for every tool and nothing extra', () => {
    const loaderNames = Object.keys(AGENT_TOOL_ROUTE_LOADERS).sort();
    const catalogNames = AGENT_TOOL_CATALOG.map((tool) => tool.name).sort();
    expect(loaderNames).toEqual(catalogNames);
  });

  it('keeps the per-turn cap aligned with the messaging registry', () => {
    expect(MAX_AGENT_TOOL_CALLS_PER_TURN).toBe(3);
  });
});
