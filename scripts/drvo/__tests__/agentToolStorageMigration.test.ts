import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { checksumFile } from '../checksum';
import { DRVO_MIGRATIONS, assertDrvoMigrationManifestValid } from '../migrations/index';
import { agentToolStorageMigration } from '../migrations/030-agent-tool-storage';
import { readSqlBatches } from '../sqlBatch';

const SQL_PATH = path.join(process.cwd(), 'db/drvo-migrations/030-agent-tool-storage/schema.sql');
const sqlText = fs.readFileSync(SQL_PATH, 'utf8');
const sqlNoComments = sqlText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
const escalationSrc = fs.readFileSync(
  path.join(process.cwd(), 'src/modules/agent-tools/escalation.ts'),
  'utf8',
);

describe('DRVO migration 030 agent-tool-storage', () => {
  const m = DRVO_MIGRATIONS.find((x) => x.migrationKey === 'agent-tool-storage')!;

  it('is registered as id 30 with control metadata', () => {
    expect(() => assertDrvoMigrationManifestValid()).not.toThrow();
    expect(m).toBe(agentToolStorageMigration);
    expect(m.migrationId).toBe(30);
    expect(m.dependencies).toEqual(['platform-core']);
    expect(m.control).toMatchObject({
      kind: 'schema',
      risk: 'LOW',
      requiresBackup: false,
      lockProfile: 'short',
    });
    expect(m.control.rollbackStrategy.trim().length).toBeGreaterThan(0);
    expect(m.checksum).toBe(checksumFile(SQL_PATH));
  });

  it('SQL is a single transactional batch that never destroys existing data', () => {
    expect(readSqlBatches(SQL_PATH)).toHaveLength(1);
    expect(sqlNoComments).toContain('SET XACT_ABORT ON');
    expect(sqlNoComments).toContain('BEGIN TRANSACTION');
    expect(sqlNoComments).toContain('COMMIT TRANSACTION');
    expect(sqlNoComments).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sqlNoComments).not.toMatch(/\bDELETE\s+FROM\b/i);
    expect(sqlNoComments).not.toMatch(/\bTRUNCATE\b/i);
    expect(sqlNoComments).not.toMatch(/\bALTER\s+TABLE\b/i);
  });

  it('is idempotent: every object is created behind an existence guard', () => {
    expect(sqlNoComments).toContain("IF OBJECT_ID(N'dbo.TblAgentToolAudit', N'U') IS NULL");
    expect(sqlNoComments).toContain("IF OBJECT_ID(N'dbo.TblBotEscalation', N'U') IS NULL");
    expect(sqlNoComments).toMatch(/IF NOT EXISTS \(SELECT 1 FROM sys\.indexes/);
  });

  it('creates the audit table the audit line writes to', () => {
    for (const column of [
      'AuditId',
      'ContractVersion',
      'CatalogVersion',
      'ToolName',
      'Status',
      'ArgsHash',
      'DurationMs',
      'TenantId',
      'BranchId',
      'RequestId',
    ]) {
      expect(sqlNoComments).toContain(column);
    }
    expect(sqlNoComments).toContain("CHECK (Status IN ('success','denied','error','invalid_input','unknown_tool','disabled','rate_limited'))");
    expect(sqlNoComments).toContain("CHECK (ArgsHash NOT LIKE '%[^0-9a-f]%')");
  });

  it('creates the escalation table the escalation record writes to', () => {
    for (const column of [
      'EscalationId',
      'Reason',
      'Tag',
      'Requested',
      'Refusal',
      'Screen',
      'TurnId',
      'Attempted',
      'TicketRef',
    ]) {
      expect(sqlNoComments).toContain(column);
    }
    expect(sqlNoComments).toContain(
      "CHECK (Reason IN ('no_tool','permission_denied','invalid_input','route_error','turn_limit','unsupported_write'))",
    );
    expect(sqlNoComments).toContain('CHECK (ISJSON(Attempted) = 1)');
    expect(sqlNoComments).toContain("DEFAULT 'open'");
  });

  it('keeps the column widths wide enough for the records the module builds', () => {
    const maxRequested = Number(/MAX_ESCALATION_REQUEST_CHARS = (\d+)/.exec(escalationSrc)?.[1]);
    expect(maxRequested).toBeGreaterThan(0);
    // The record appends an ellipsis to a bounded string, so the column must hold one more.
    expect(sqlNoComments).toMatch(new RegExp(`Requested\\s+NVARCHAR\\(${maxRequested + 12}\\)`));
    expect(escalationSrc).toContain("reason: 'unsupported_write'");
    expect(sqlNoComments).toContain("'unsupported_write'");
  });
});
