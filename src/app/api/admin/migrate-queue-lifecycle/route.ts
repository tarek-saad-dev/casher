/**
 * POST /api/admin/migrate-queue-lifecycle
 * Runs the queue lifecycle migration (idempotent).
 * Protected: platform operator only (global schema/data maintenance).
 */
import { NextResponse } from 'next/server';
import { getPool } from '@/lib/db';
import { requirePlatformOperator } from '@/lib/api-auth';
import {queueLifecycleKnownTimingSql} from '@/lib/queue/lifecycleKnownTimingSql';

export const runtime = 'nodejs';

export async function POST() {
  try {
    // Auth: require admin
    const operator = await requirePlatformOperator();
    if (operator instanceof NextResponse) return operator;

    const db = await getPool();

    // Add columns to QueueTickets (idempotent)
    await db.request().query(`
      IF COL_LENGTH('dbo.QueueTickets', 'ExpectedStartAt') IS NULL
        ALTER TABLE dbo.QueueTickets ADD ExpectedStartAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.QueueTickets', 'ExpectedEndAt') IS NULL
        ALTER TABLE dbo.QueueTickets ADD ExpectedEndAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.QueueTickets', 'DurationMinutes') IS NULL
        ALTER TABLE dbo.QueueTickets ADD DurationMinutes INT NULL;
      IF COL_LENGTH('dbo.QueueTickets', 'PrintedAt') IS NULL
        ALTER TABLE dbo.QueueTickets ADD PrintedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.QueueTickets', 'PrintCount') IS NULL
        ALTER TABLE dbo.QueueTickets ADD PrintCount INT NOT NULL DEFAULT 0;
      IF COL_LENGTH('dbo.QueueTickets', 'LastStatusChangedAt') IS NULL
        ALTER TABLE dbo.QueueTickets ADD LastStatusChangedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.QueueTickets', 'AutoClosedAt') IS NULL
        ALTER TABLE dbo.QueueTickets ADD AutoClosedAt DATETIME2 NULL;
      IF COL_LENGTH('dbo.QueueTickets', 'AutoCloseReason') IS NULL
        ALTER TABLE dbo.QueueTickets ADD AutoCloseReason NVARCHAR(100) NULL;
    `);

    // Create QueueTicketStatusHistory table (idempotent)
    await db.request().query(`
      IF OBJECT_ID('dbo.QueueTicketStatusHistory', 'U') IS NULL
      BEGIN
        CREATE TABLE dbo.QueueTicketStatusHistory (
          ID                INT IDENTITY(1,1) PRIMARY KEY,
          QueueTicketID     INT NOT NULL,
          OldStatus         NVARCHAR(30) NULL,
          NewStatus         NVARCHAR(30) NOT NULL,
          ChangedAt         DATETIME2 NOT NULL DEFAULT GETDATE(),
          ChangedByUserID   INT NULL,
          Source            NVARCHAR(50) NULL,
          Notes             NVARCHAR(500) NULL
        );
        CREATE INDEX IX_QTSH_TicketID ON dbo.QueueTicketStatusHistory(QueueTicketID);
        CREATE INDEX IX_QTSH_ChangedAt ON dbo.QueueTicketStatusHistory(ChangedAt);
      END;
    `);

    // Backfill only already-known timing/status values. DurationMinutes is
    // authoritative ticket-head evidence: never synthesize historical values
    // from optional detail, fallback estimates, or a default duration.
    await db.request().query(queueLifecycleKnownTimingSql);


    return NextResponse.json({ ok: true, message: 'Queue lifecycle migration complete' });
  } catch (err) {
    console.error('[migrate-queue-lifecycle]', err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Migration failed' },
      { status: 500 }
    );
  }
}
