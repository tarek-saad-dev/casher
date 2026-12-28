import 'server-only';
import { getPool, sql } from '@/lib/db';
import {
  WHATSAPP_CONTROL_IDS,
  WHATSAPP_CONTROL_KEYS,
  effectiveControls,
  switchesFromRows,
  type WhatsAppControls,
} from './whatsappControlsModel';

type Db = { request(): InstanceType<typeof sql.Request> };
const CACHE_MS = 30_000;
let cache: { at: number; switches: WhatsAppControls } | null = null;

/** The admin switches (a missing row is on). Cached 30 s; a save clears the cache. */
export async function readWhatsAppSwitches(db?: Db): Promise<WhatsAppControls> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.switches;
  const pool = db ?? (await getPool());
  const names = WHATSAPP_CONTROL_IDS.map((id) => WHATSAPP_CONTROL_KEYS[id]);
  const req = pool.request();
  names.forEach((n, i) => req.input(`wa${i}`, sql.NVarChar(50), n));
  const r = await req.query<{ Name: string; Value: number }>(
    `SELECT Name, Value FROM dbo.TblSettingValues WHERE Name IN (${names.map((_, i) => `@wa${i}`).join(',')})`);
  const switches = switchesFromRows(r.recordset);
  cache = { at: Date.now(), switches };
  return switches;
}

/** What goes out right now. If the switches can't be read, nothing new goes out. */
export async function readEffectiveWhatsAppControls(): Promise<WhatsAppControls> {
  try {
    return effectiveControls(await readWhatsAppSwitches());
  } catch (err) {
    console.log(`[cut-club-whatsapp] switches unreadable, sending none: ${err instanceof Error ? err.message : err}`);
    const none = {} as WhatsAppControls;
    for (const id of WHATSAPP_CONTROL_IDS) none[id] = false;
    return none;
  }
}

export async function saveWhatsAppSwitches(patch: Partial<WhatsAppControls>, db?: Db): Promise<WhatsAppControls> {
  const pool = db ?? (await getPool());
  for (const [id, on] of Object.entries(patch) as Array<[keyof WhatsAppControls, boolean]>) {
    await pool.request().input('name', sql.NVarChar(50), WHATSAPP_CONTROL_KEYS[id]).input('value', sql.Decimal(10, 2), on ? 1 : 0).query(`
      UPDATE dbo.TblSettingValues SET Value = @value WHERE Name = @name;
      IF @@ROWCOUNT = 0 INSERT dbo.TblSettingValues (Name, Value) VALUES (@name, @value);`);
  }
  cache = null;
  return readWhatsAppSwitches(pool);
}
