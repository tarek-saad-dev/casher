IF DB_NAME()<>N'CasherDeductionRouteSmoke' THROW 51090,'Refusing non-disposable schema',1;
CREATE TABLE dbo.CasherRouteFixtureMarker(ID int PRIMARY KEY);
INSERT dbo.CasherRouteFixtureMarker VALUES(912);
DECLARE @tenant uniqueidentifier='da1bbe10-94ab-42b3-88bf-76dd0905b201';
INSERT dbo.TblBranch(BranchID,IsActive) VALUES(7,1);
INSERT dbo.TblNewDay(ID,BranchID,NewDay,Status) VALUES(8,7,'20261221',1);
INSERT dbo.TblShift(ShiftID,ShiftName) VALUES(1,N'fixture shift');
INSERT dbo.TblUser(UserID,UserName) VALUES(1,N'fixture user');
INSERT dbo.TblShiftMove(ID,BranchID,UserID,ShiftID,NewDay,BusinessDayID,StartDate,StartTime,Status)
VALUES(9,7,1,1,'20261221',8,'20261221','9:00 AM',1);
INSERT dbo.TblEmp(EmpID,TenantId,EmpName,isActive,Job) VALUES(2,@tenant,N'fixture',1,N'fixture');
INSERT dbo.TblEmpBranchAssignment(ID,EmpID,BranchID,IsActive,EffectiveFrom,CanReceiveBookings) VALUES(1,2,7,1,'20261201',0);
INSERT dbo.Location(TenantId,LegacyBranchId,LocationId,BranchCode,Timezone,Status)
VALUES(@tenant,7,NEWID(),N'fixture',N'Africa/Cairo',N'active');
INSERT dbo.TblPaymentMethods(PaymentID,TenantId) VALUES(3,@tenant);
INSERT dbo.TblExpINCat(TenantId,CatName,ExpINType) VALUES(@tenant,N'fixture advance category',N'مصروفات');
INSERT dbo.TblExpCatEmpMap(ID,EmpID,ExpINID,IsActive,TxnKind,ModifiedDate) VALUES(1,2,4000,1,N'advance',SYSUTCDATETIME());
