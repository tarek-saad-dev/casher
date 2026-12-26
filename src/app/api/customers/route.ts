import { NextRequest, NextResponse } from 'next/server';
import { getPool, sql } from '@/lib/db';
import { validateCustomerSource } from '@/lib/customerSource';
import {requireDecemberReception} from '@/lib/campaigns/december-exam/receptionAuth';
import {normalizeEgyptianMobile} from '@/lib/campaigns/december-exam/registration';
import {decemberPhoneSql,decemberCanonicalPhoneSql} from '@/lib/campaigns/december-exam/phoneSql';
import {DECEMBER_CAMPAIGN_CODE} from '@/lib/campaigns/december-exam/registrationRepository';
import { authenticate, isAuthResult } from '@/lib/api-auth';
import { bindMobileVariants, isUsableCustomerPhone } from '@/lib/publicBookingHelpers';
import { toLocalEgyptMobile } from '@/lib/phone/egyptMobile';

// GET /api/customers?q=search_term
export async function GET(req: NextRequest) {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth;
  const q = req.nextUrl.searchParams.get('q') || '';
  if (q.length < 1) {
    return NextResponse.json([]);
  }

  try {
    const db = await getPool();
    const result = await db.request()
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .input('q', sql.NVarChar(100), `%${q}%`)
      .query(`
        SELECT TOP 20
          ClientID, [Name], Mobile, BirthDate, Address, RegisterDate, Notes,
          CameFrom, CameFromDetails, ReferralCode
        FROM [dbo].[TblClient]
        WHERE TenantId = @tenantId AND ([Name] LIKE @q OR Mobile LIKE @q)
        ORDER BY [Name]
      `);
    return NextResponse.json(result.recordset);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/customers] GET error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST /api/customers  { name, mobile, birthDate, address, notes, cameFrom, cameFromDetails, referralCode }
export async function POST(req: NextRequest) {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth;

  let decemberTx:import('mssql').Transaction|null=null;
  try {
    const body = await req.json();
    const { name, mobile, birthDate, address, notes, cameFrom, cameFromDetails, referralCode,
      whatsappOffersConsentConfirmed,decemberRegistrationCode } = body;
    let decemberCode:string|null=null,decemberPhone:string|null=null;
    if(decemberRegistrationCode!==undefined){
      const staff=await requireDecemberReception();
      if(!isAuthResult(staff))return staff;
      if(staff.tenantId.toLowerCase()!==auth.tenantId.toLowerCase()||typeof decemberRegistrationCode!=='string'||!/^CUT-[A-F0-9]{16}$/.test(decemberRegistrationCode))
        return NextResponse.json({error:'كود تسجيل ديسمبر غير صالح.'},{status:400});
      try{decemberPhone=normalizeEgyptianMobile(mobile);}catch{return NextResponse.json({error:'رقم تسجيل ديسمبر غير صالح.'},{status:400});}
      decemberCode=decemberRegistrationCode;
    }
    // A stored phone number alone is not evidence of marketing consent.
    if (whatsappOffersConsentConfirmed != null &&
        typeof whatsappOffersConsentConfirmed !== 'boolean') {
      return NextResponse.json({ error: 'تأكيد موافقة عروض واتساب غير صالح' }, { status: 400 });
    }
    const marketingConsent = whatsappOffersConsentConfirmed === true;
    const consentPhone = typeof mobile === 'string'
      ? mobile.trim().replace(/[\s()-]/g, '')
      : '';
    if (marketingConsent && !/^\+?\d{10,15}$/.test(consentPhone)) {
      return NextResponse.json({ error: 'رقم هاتف صالح مطلوب لتوثيق موافقة عروض واتساب' }, { status: 400 });
    }

    if (!name || name.trim().length === 0) {
      return NextResponse.json({ error: 'الاسم مطلوب' }, { status: 400 });
    }

    const sourceValidation = validateCustomerSource(cameFrom, cameFromDetails, referralCode);
    if (cameFrom !== undefined && cameFrom !== null && cameFrom !== '' && Object.keys(sourceValidation.errors).length > 0) {
      return NextResponse.json({ error: sourceValidation.errors.cameFrom || sourceValidation.errors.cameFromDetails || sourceValidation.errors.referralCode || 'بيانات المصدر غير صالحة' }, { status: 400 });
    }

    const db = await getPool();
    if (marketingConsent) {
      const columns = await db.request().query(
        "SELECT COL_LENGTH(N'dbo.TblClient', N'OffersConsentPhone') AS HasPhone," +
        " COL_LENGTH(N'dbo.TblClient', N'OffersConsentedAtUtc') AS HasTimestamp," +
        " COL_LENGTH(N'dbo.TblClient', N'OffersConsentEvidence') AS HasEvidence"
      );
      const column = columns.recordset[0];
      if (column?.HasPhone == null || column?.HasTimestamp == null || column?.HasEvidence == null) {
        return NextResponse.json({ error: 'توثيق موافقة عروض واتساب غير جاهز على قاعدة البيانات' }, { status: 503 });
      }
    }
    if(decemberCode){
      decemberTx=new sql.Transaction(db);
      await decemberTx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      const registration=await new sql.Request(decemberTx).input('tenant',sql.UniqueIdentifier,auth.tenantId).input('campaign',sql.VarChar(48),DECEMBER_CAMPAIGN_CODE).input('code',sql.VarChar(32),decemberCode).input('phone',sql.VarChar(16),decemberPhone).query(`
        SELECT p.ParticipantId FROM dbo.CutOfferParticipant p WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.CutOfferCampaign c WITH(HOLDLOCK) ON c.TenantId=p.TenantId AND c.CampaignId=p.CampaignId
        WHERE p.TenantId=@tenant AND c.Code=@campaign AND c.Status='ACTIVE'
        AND c.StartsAtUtc<=SYSUTCDATETIME() AND c.EndsAtUtc>SYSUTCDATETIME()
        AND p.ReferralCode=@code AND p.PhoneNormalized=@phone AND p.ClientId IS NULL
      `);
      if(registration.recordset.length!==1){
        await decemberTx.rollback();decemberTx=null;
        return NextResponse.json({error:'التسجيل أو الرقم اتغير. ارجع للشلة وحدّث الحالة.'},{status:409});
      }
      const matches=await new sql.Request(decemberTx).input('tenant',sql.UniqueIdentifier,auth.tenantId).input('phone',sql.VarChar(16),decemberPhone).query(`
        SELECT TOP(1) ClientID FROM dbo.TblClient WITH(UPDLOCK,HOLDLOCK)
        CROSS APPLY(SELECT ${decemberPhoneSql('Mobile')} AS clean) m
        WHERE TenantId=@tenant AND ${decemberCanonicalPhoneSql}=@phone
      `);
      if(matches.recordset.length){
        await decemberTx.rollback();decemberTx=null;
        return NextResponse.json({error:'يوجد عميل بهذا الرقم بالفعل. اقفل النافذة وافتح العميل من الشلة مرة أخرى.'},{status:409});
      }
    }
    // One profile per number (Tarek 2026-12-26): save the local 01… form, and if this number
    // already has a profile (in any older spelling) hand that profile back instead of a second one.
    const rawMobile = typeof mobile === 'string' ? mobile.trim() : '';
    const storedMobile = rawMobile ? (toLocalEgyptMobile(rawMobile) ?? rawMobile) : null;
    if (!decemberTx && storedMobile && toLocalEgyptMobile(storedMobile) && isUsableCustomerPhone(storedMobile)) {
      const findReq = db.request().input('tenantId', sql.UniqueIdentifier, auth.tenantId);
      const mv = bindMobileVariants(findReq, storedMobile);
      const existing = await findReq.query(`
        SELECT TOP (1) ClientID, [Name], Mobile, BirthDate, Address, Notes, RegisterDate,
          CameFrom, CameFromDetails, ReferralCode
        FROM dbo.TblClient
        WHERE TenantId = @tenantId AND ${mv.where}
        ORDER BY ${mv.orderBy}
      `);
      if (existing.recordset.length) {
        return NextResponse.json({ ...existing.recordset[0], alreadyExisted: true }, { status: 200 });
      }
    }
    const result = await (decemberTx?new sql.Request(decemberTx):db.request())
      .input('consentPhone', sql.NVarChar(30), marketingConsent ? consentPhone : null)
      .input('tenantId', sql.UniqueIdentifier, auth.tenantId)
      .input('name', sql.NVarChar(100), name.trim())
      .input('mobile', sql.NVarChar(30), storedMobile)
      .input('birthDate', sql.Date, birthDate || null)
      .input('address', sql.NVarChar(200), address?.trim() || null)
      .input('notes', sql.NVarChar(500), notes?.trim() || null)
      .input('cameFrom', sql.NVarChar(50), sourceValidation.cameFrom)
      .input('cameFromDetails', sql.NVarChar(150), sourceValidation.cameFromDetails)
      .input('referralCode', sql.NVarChar(50), sourceValidation.referralCode)
      .query(marketingConsent ? `
        INSERT INTO dbo.TblClient
          (TenantId, [Name], Mobile, BirthDate, Address, Notes, RegisterDate,
           CameFrom, CameFromDetails, ReferralCode, OffersConsentPhone,
           OffersConsentedAtUtc, OffersConsentEvidence)
        OUTPUT INSERTED.ClientID, INSERTED.[Name], INSERTED.Mobile,
          INSERTED.BirthDate, INSERTED.Address, INSERTED.Notes,
          INSERTED.RegisterDate, INSERTED.CameFrom,
          INSERTED.CameFromDetails, INSERTED.ReferralCode
        VALUES (@tenantId, @name, @mobile, @birthDate, @address, @notes,
          GETDATE(), @cameFrom, @cameFromDetails, @referralCode,
          @consentPhone, SYSUTCDATETIME(),
          N'STAFF_CONFIRMED_CUSTOMER_WHATSAPP_OFFERS')
      ` : `
        INSERT INTO dbo.TblClient
          (TenantId, [Name], Mobile, BirthDate, Address, Notes, RegisterDate,
           CameFrom, CameFromDetails, ReferralCode)
        OUTPUT INSERTED.ClientID, INSERTED.[Name], INSERTED.Mobile,
          INSERTED.BirthDate, INSERTED.Address, INSERTED.Notes,
          INSERTED.RegisterDate, INSERTED.CameFrom,
          INSERTED.CameFromDetails, INSERTED.ReferralCode
        VALUES (@tenantId, @name, @mobile, @birthDate, @address, @notes,
          GETDATE(), @cameFrom, @cameFromDetails, @referralCode)
      `);

    if(decemberTx){await decemberTx.commit();decemberTx=null;}
    return NextResponse.json(result.recordset[0], { status: 201 });
  } catch (err: unknown) {
    if(decemberTx)await decemberTx.rollback().catch(()=>null);
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/customers] POST error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
