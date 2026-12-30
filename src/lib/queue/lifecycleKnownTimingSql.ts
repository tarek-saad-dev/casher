/** Fixed lifecycle timing backfill. Never infers or modifies queue duration. */
export const queueLifecycleKnownTimingSql=`
      UPDATE qt
      SET
        qt.ExpectedStartAt = COALESCE(qt.ExpectedStartAt, qt.EstimatedStartTime),
        qt.LastStatusChangedAt = COALESCE(qt.LastStatusChangedAt,
          qt.ServiceEndedAt, qt.ServiceStartedAt, qt.ArrivedAt, qt.CalledAt, qt.CreatedTime)
      FROM dbo.QueueTickets qt
      WHERE qt.ExpectedStartAt IS NULL OR qt.LastStatusChangedAt IS NULL;

      UPDATE qt
      SET qt.ExpectedEndAt = DATEADD(MINUTE, qt.DurationMinutes, qt.ExpectedStartAt)
      FROM dbo.QueueTickets qt
      WHERE qt.ExpectedEndAt IS NULL AND qt.ExpectedStartAt IS NOT NULL
        AND qt.DurationMinutes > 0;
`;
