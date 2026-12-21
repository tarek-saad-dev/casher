import sql from 'mssql';
import { MARKETING_ATTRIBUTION_MAX_LENGTH } from './prepareBookingMarketingJson';

/** Existing booking head INSERT with optional server-validated metadata.
 * The caller owns the transaction and binds all business parameters first.
 */
export function insertBookingHead(request: sql.Request, marketingJson: string | null) {
  if (marketingJson !== null) {
    request.input('marketingJson', sql.NVarChar(MARKETING_ATTRIBUTION_MAX_LENGTH), marketingJson);
  }
  return request.query(`
    INSERT INTO [dbo].[Bookings]
      (ClientID, AssignedEmpID, BookingDate, StartTime, EndTime,
       Status, Source, Notes, BookingCode, CreatedByUserID, BranchID,
       PublicWorkDate, PublicDayOffset, AbsoluteStartUtc, AbsoluteEndUtc,
       PlanFingerprint, IdempotencyRequestID${marketingJson !== null ? ', MarketingAttributionJson' : ''})
    OUTPUT INSERTED.BookingID
    VALUES
      (@clientId, @empId, @bDate, @sTime, @eTime,
       'confirmed', @source, @notes, @code, @createdBy, @branchId,
       @workDate, @dayOffset, @absStart, @absEnd,
       @planFp, @idemReqId${marketingJson !== null ? ', @marketingJson' : ''})
  `);
}
