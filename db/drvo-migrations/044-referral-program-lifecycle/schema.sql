-- Administrative approval ledger only. Never selected by live checkout.
SET NOCOUNT ON;
GO
IF OBJECT_ID(N'dbo.ReferralProgramLifecycleEvent',N'U') IS NULL
BEGIN
 CREATE TABLE dbo.ReferralProgramLifecycleEvent(
   TenantId UNIQUEIDENTIFIER NOT NULL,
   ProgramId UNIQUEIDENTIFIER NOT NULL,
   Revision INT NOT NULL,
   ProgramVersion INT NOT NULL,
   Action NVARCHAR(16) NOT NULL,
   State NVARCHAR(16) NOT NULL,
   ActorUserId INT NOT NULL,
   CreatedAtUtc DATETIME2(3) NOT NULL CONSTRAINT DF_ReferralLifecycle_Created DEFAULT SYSUTCDATETIME(),
   CONSTRAINT PK_ReferralProgramLifecycleEvent PRIMARY KEY(TenantId,ProgramId,Revision),
   CONSTRAINT FK_ReferralLifecycle_Draft FOREIGN KEY(TenantId,ProgramId,ProgramVersion)
     REFERENCES dbo.ReferralProgramDraftVersion(TenantId,ProgramId,Version),
   CONSTRAINT CK_ReferralLifecycle_Revision CHECK(Revision BETWEEN 1 AND 1000000 AND ActorUserId>0),
   CONSTRAINT CK_ReferralLifecycle_ActionState CHECK(
     (Action IN(N'APPROVE',N'RESUME') AND State=N'APPROVED') OR
     (Action=N'PAUSE' AND State=N'PAUSED') OR (Action=N'END' AND State=N'ENDED'))
 );
END;
GO
