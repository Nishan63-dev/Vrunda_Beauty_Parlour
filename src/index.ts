import { Hono } from 'hono';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { D1Database } from './d1-types';

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
let cachedDbSessionSecret: string | null = null;

// Simple in-memory rate limiting for PIN verification
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export type Bindings = {
  DB: D1Database;
  ADMIN_PIN?: string;
  SESSION_SECRET?: string;
};

function getAdminPin(env?: Bindings): string {
  const fromBinding = env?.ADMIN_PIN?.trim();
  if (fromBinding) return fromBinding;
  if (typeof process !== 'undefined' && process.env?.ADMIN_PIN?.trim()) {
    return process.env.ADMIN_PIN.trim();
  }
  return '';
}

async function getSessionSecret(db: D1Database, env?: Bindings): Promise<string> {
  const fromBinding = env?.SESSION_SECRET?.trim();
  if (fromBinding) return fromBinding;
  if (typeof process !== 'undefined' && process.env?.SESSION_SECRET?.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  if (cachedDbSessionSecret) return cachedDbSessionSecret;

  const existing = await db
    .prepare('SELECT "value" FROM settings WHERE "key" = ?')
    .bind('session_secret')
    .first<{ value: string }>();
  if (existing?.value) {
    cachedDbSessionSecret = existing.value;
    return cachedDbSessionSecret;
  }

  const generated = randomBytes(32).toString('hex');
  await db
    .prepare('INSERT OR IGNORE INTO settings ("key", "value") VALUES (?, ?)')
    .bind('session_secret', generated)
    .run();
  const saved = await db
    .prepare('SELECT "value" FROM settings WHERE "key" = ?')
    .bind('session_secret')
    .first<{ value: string }>();
  cachedDbSessionSecret = saved?.value || generated;
  return cachedDbSessionSecret;
}

const app = new Hono<{ Bindings: Bindings }>();

app.onError((err, c) => {
  console.error('Unhandled API Error:', err);
  return c.json({ error: 'Internal server error' }, 500);
});

// ─────────────────────────────────────────────
// TIMEZONE (IST) & VALIDATION HELPERS
// ─────────────────────────────────────────────
function getIstToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getIstTimestamp(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

function isValidDateStr(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

function isValidMonthStr(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}$/.test(v);
}

function isValidPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^\d{4,6}$/.test(pin.trim());
}

function isValidPhotoData(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (typeof v !== 'string') return false;
  if (v.length > 2_500_000) return false;
  return /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(v);
}

function normalizePhoneDigits(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('91')) return digits.slice(-10);
  if (digits.length > 10 && digits.startsWith('0')) return digits.slice(-10);
  return digits;
}

function isValidTimeStr(v: unknown): v is string {
  return typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);
}

function timeToMinutes(t: string): number {
  const [h, m] = String(t || '00:00').split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function addDaysToDateStr(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

const VALID_APPT_STATUSES = new Set(['pending', 'confirmed', 'completed', 'cancelled']);
const VALID_PAYMENT_METHODS = new Set(['cash', 'upi', 'card']);
const VALID_CHOLI_STATUSES = new Set(['available', 'rented']);
const VALID_EXPENSE_CATEGORIES = new Set([
  'Products & Cosmetics',
  'Staff Salary & Commission',
  'Rent & Utilities',
  'Equipment & Maintenance',
  'Marketing & Packaging',
  'Other',
]);

// ─────────────────────────────────────────────
// PIN HASHING & SIGNED BEARER TOKENS
// ─────────────────────────────────────────────
function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPinHash(pin: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const actual = scryptSync(pin, salt, 32);
    const expected = Buffer.from(expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function signSessionToken(secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'owner',
      iat: Date.now(),
      exp: Date.now() + TOKEN_TTL_MS,
      nonce: randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string, secret: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;

  const expectedSig = createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqualStrings(sig, expectedSig)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    return decoded.sub === 'owner' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

function getClientKey(c: any): string {
  const fwd = c.req.header('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return c.req.header('x-real-ip') || 'local';
}

function checkRateLimit(key: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true };
}

function recordFailedAttempt(key: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearFailedAttempts(key: string): void {
  loginAttempts.delete(key);
}

// ─────────────────────────────────────────────
// DATABASE INITIALIZATION & MIGRATIONS
// ─────────────────────────────────────────────
let isDbReady = false;
let lastInitError: string | null = null;

async function mergeDuplicateOrdersInDb(db: D1Database): Promise<{ mergedGroups: number; removedCount: number }> {
  try {
    const { results: allAppts } = await db.prepare('SELECT * FROM appointments ORDER BY id ASC').all();
    if (!allAppts || allAppts.length === 0) {
      return { mergedGroups: 0, removedCount: 0 };
    }

    const groups: Record<string, any[]> = {};
    for (const a of allAppts as any[]) {
      if (a.status === 'cancelled') continue;
      const cleanName = (a.customer_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const cleanPhone = normalizePhoneDigits(a.customer_phone || '');
      const key = `${cleanName}||${cleanPhone}||${a.appointment_date}||${a.appointment_time}`;
      if (!groups[key]) groups[key] = [];
      groups[key].push(a);
    }

    let mergedGroups = 0;
    let removedCount = 0;

    for (const group of Object.values(groups)) {
      if (group.length <= 1) continue;

      mergedGroups++;
      const primary = group[0];
      const duplicates = group.slice(1);
      const dupIds = duplicates.map((d) => d.id);

      if (!primary.notes) {
        const foundNote = duplicates.find((d) => d.notes && d.notes.trim());
        if (foundNote) primary.notes = foundNote.notes;
      }

      if (group.some((d) => d.is_bridal === 1)) {
        primary.is_bridal = 1;
      }

      const { results: primaryServices } = await db
        .prepare('SELECT * FROM appointment_services WHERE appointment_id = ?')
        .bind(primary.id)
        .all();
      const existingSrvNames = new Set(
        (primaryServices || []).map((s: any) => (s.service_name || '').trim().toLowerCase())
      );

      for (const dup of duplicates) {
        const { results: dupServices } = await db
          .prepare('SELECT * FROM appointment_services WHERE appointment_id = ?')
          .bind(dup.id)
          .all();
        for (const s of (dupServices || []) as any[]) {
          const sName = (s.service_name || '').trim().toLowerCase();
          if (!existingSrvNames.has(sName)) {
            existingSrvNames.add(sName);
            await db.prepare('UPDATE appointment_services SET appointment_id = ? WHERE id = ?').bind(primary.id, s.id).run();
          } else {
            await db.prepare('DELETE FROM appointment_services WHERE id = ?').bind(s.id).run();
          }
        }
      }

      for (const dup of duplicates) {
        await db.prepare('UPDATE appointment_sessions SET appointment_id = ? WHERE appointment_id = ?').bind(primary.id, dup.id).run();
        try {
          await db.prepare('UPDATE appointment_cholis SET appointment_id = ? WHERE appointment_id = ?').bind(primary.id, dup.id).run();
        } catch {}
      }

      const allApptIds = [primary.id, ...dupIds];
      const placeholders = allApptIds.map(() => '?').join(',');
      const { results: allPayments } = await db
        .prepare(`SELECT * FROM payments WHERE appointment_id IN (${placeholders}) ORDER BY payment_date ASC, id ASC`)
        .bind(...allApptIds)
        .all();

      const seenBookingPayments = new Set<string>();
      for (const p of (allPayments || []) as any[]) {
        const pAmt = Number(p.amount) || 0;
        const pNote = (p.note || '').trim().toLowerCase();
        const isBookingDeposit = pNote.includes('booking') || pNote.includes('deposit') || pNote.includes('full payment');

        if (isBookingDeposit) {
          const depKey = `${pAmt}_${pNote}`;
          if (seenBookingPayments.has(depKey)) {
            await db.prepare('DELETE FROM payments WHERE id = ?').bind(p.id).run();
            continue;
          }
          seenBookingPayments.add(depKey);
        }
        if (p.appointment_id !== primary.id) {
          await db.prepare('UPDATE payments SET appointment_id = ? WHERE id = ?').bind(primary.id, p.id).run();
        }
      }

      const sumRes = await db
        .prepare('SELECT COALESCE(SUM(amount), 0) as total_paid FROM payments WHERE appointment_id = ?')
        .bind(primary.id)
        .first<{ total_paid: number }>();

      let newPaid = sumRes?.total_paid ?? 0;
      if (newPaid === 0 && primary.paid_amount > 0 && (!allPayments || allPayments.length === 0)) {
        newPaid = primary.paid_amount;
      }

      const totalBill = Number(primary.total_amount) || 0;
      const newStatus = newPaid >= totalBill && totalBill > 0 ? 'paid' : newPaid > 0 ? 'partial' : 'pending';

      await db
        .prepare(
          `UPDATE appointments SET paid_amount = ?, payment_status = ?, notes = ?, is_bridal = ?, updated_at = ? WHERE id = ?`
        )
        .bind(newPaid, newStatus, primary.notes || '', primary.is_bridal || 0, getIstTimestamp(), primary.id)
        .run();

      for (const dup of duplicates) {
        await db.prepare('DELETE FROM payments WHERE appointment_id = ?').bind(dup.id).run();
        await db.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').bind(dup.id).run();
        await db.prepare('DELETE FROM appointment_sessions WHERE appointment_id = ?').bind(dup.id).run();
        try {
          await db.prepare('DELETE FROM appointment_cholis WHERE appointment_id = ?').bind(dup.id).run();
        } catch {}
        await db.prepare('DELETE FROM appointments WHERE id = ?').bind(dup.id).run();
        removedCount++;
      }
    }

    return { mergedGroups, removedCount };
  } catch (e: any) {
    console.error('Error in mergeDuplicateOrdersInDb:', e);
    return { mergedGroups: 0, removedCount: 0 };
  }
}

async function ensureDbInitialized(db: D1Database) {
  if (isDbReady) return;

  try {
    await db.prepare('CREATE TABLE IF NOT EXISTS settings ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)').run();
    await db
      .prepare(
        'CREATE TABLE IF NOT EXISTS services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT NOT NULL, price REAL NOT NULL, duration_minutes INTEGER DEFAULT 30, is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP)'
      )
      .run();
    await db
      .prepare(
        "CREATE TABLE IF NOT EXISTS appointments (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, customer_phone TEXT NOT NULL, appointment_date TEXT NOT NULL, appointment_time TEXT NOT NULL, total_amount REAL NOT NULL DEFAULT 0, paid_amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'confirmed', payment_status TEXT NOT NULL DEFAULT 'pending', notes TEXT, is_bridal INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"
      )
      .run();
    await db
      .prepare(
        'CREATE TABLE IF NOT EXISTS appointment_services (id INTEGER PRIMARY KEY AUTOINCREMENT, appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE, service_id INTEGER, service_name TEXT NOT NULL, price REAL NOT NULL)'
      )
      .run();
    await db
      .prepare(
        'CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE, amount REAL NOT NULL, payment_method TEXT NOT NULL, payment_date TEXT DEFAULT CURRENT_TIMESTAMP, note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)'
      )
      .run();
    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS appointment_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
          session_title TEXT,
          session_date TEXT NOT NULL,
          session_time TEXT NOT NULL,
          services_list TEXT,
          status TEXT DEFAULT 'confirmed',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();
    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS cholis (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          category TEXT DEFAULT 'Bridal',
          rent_price REAL NOT NULL DEFAULT 0,
          sale_price REAL DEFAULT 0,
          photo_data TEXT,
          status TEXT DEFAULT 'available',
          notes TEXT,
          rented_to TEXT DEFAULT '',
          rented_phone TEXT DEFAULT '',
          return_date TEXT DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();

    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS expenses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'Products & Cosmetics',
          amount REAL NOT NULL DEFAULT 0,
          expense_date TEXT NOT NULL,
          payment_method TEXT NOT NULL DEFAULT 'cash',
          notes TEXT DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();
    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS staff (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          phone TEXT DEFAULT '',
          role TEXT DEFAULT 'Beautician',
          commission_rate REAL NOT NULL DEFAULT 0,
          base_salary REAL NOT NULL DEFAULT 0,
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();
    await db
      .prepare(`
        CREATE TABLE IF NOT EXISTS appointment_cholis (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
          choli_id INTEGER,
          choli_name TEXT NOT NULL,
          rent_price REAL NOT NULL DEFAULT 0,
          deposit_amount REAL NOT NULL DEFAULT 0,
          return_date TEXT DEFAULT '',
          created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `)
      .run();

    // Column migrations for existing DBs (must run before creating indexes on new columns)
    const migrations = [
      'ALTER TABLE appointments ADD COLUMN paid_amount REAL DEFAULT 0',
      'ALTER TABLE appointments ADD COLUMN is_bridal INTEGER DEFAULT 0',
      'ALTER TABLE appointments ADD COLUMN staff_id INTEGER',
      "ALTER TABLE appointments ADD COLUMN staff_name TEXT DEFAULT ''",
      "ALTER TABLE cholis ADD COLUMN rented_to TEXT DEFAULT ''",
      "ALTER TABLE cholis ADD COLUMN rented_phone TEXT DEFAULT ''",
      "ALTER TABLE cholis ADD COLUMN return_date TEXT DEFAULT ''",
    ];
    for (const sql of migrations) {
      try {
        await db.prepare(sql).run();
      } catch {}
    }

    // Indexes
    const indexes = [
      'CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(appointment_date)',
      'CREATE INDEX IF NOT EXISTS idx_appointments_status ON appointments(status)',
      'CREATE INDEX IF NOT EXISTS idx_appointments_phone ON appointments(customer_phone)',
      'CREATE INDEX IF NOT EXISTS idx_appointments_staff ON appointments(staff_id)',
      'CREATE INDEX IF NOT EXISTS idx_appointment_services_appt ON appointment_services(appointment_id)',
      'CREATE INDEX IF NOT EXISTS idx_payments_appt ON payments(appointment_id)',
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_services_active_name ON services(name) WHERE is_active = 1',
      'CREATE INDEX IF NOT EXISTS idx_sessions_date ON appointment_sessions(session_date)',
      'CREATE INDEX IF NOT EXISTS idx_sessions_appt ON appointment_sessions(appointment_id)',
      'CREATE INDEX IF NOT EXISTS idx_appointment_cholis_appt ON appointment_cholis(appointment_id)',
      'CREATE INDEX IF NOT EXISTS idx_appointment_cholis_choli ON appointment_cholis(choli_id)',
      'CREATE INDEX IF NOT EXISTS idx_cholis_category ON cholis(category)',
      'CREATE INDEX IF NOT EXISTS idx_cholis_status ON cholis(status)',
      'CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date)',
      'CREATE INDEX IF NOT EXISTS idx_staff_active ON staff(is_active)',
    ];
    for (const sql of indexes) {
      try {
        await db.prepare(sql).run();
      } catch {}
    }

    // Seed non-secret display settings if missing
    await db
      .prepare('INSERT OR IGNORE INTO settings ("key", "value") VALUES (?, ?)')
      .bind('parlour_name', 'Vrunda Beauty Parlour')
      .run();
    await db
      .prepare('INSERT OR IGNORE INTO settings ("key", "value") VALUES (?, ?)')
      .bind('parlour_phone', '+91 9876543210')
      .run();
    await db.prepare('INSERT OR IGNORE INTO settings ("key", "value") VALUES (?, ?)').bind('currency', '₹').run();

    // Migrate any legacy plaintext passcode in DB into salted scrypt hash
    const legacyPin = await db
      .prepare('SELECT "value" FROM settings WHERE "key" = ?')
      .bind('passcode')
      .first<{ value: string }>();
    const existingHash = await db
      .prepare('SELECT "value" FROM settings WHERE "key" = ?')
      .bind('passcode_hash')
      .first<{ value: string }>();

    if (legacyPin?.value && !existingHash?.value) {
      await db
        .prepare('INSERT OR REPLACE INTO settings ("key", "value") VALUES (?, ?)')
        .bind('passcode_hash', hashPin(legacyPin.value.trim()))
        .run();
      await db.prepare('DELETE FROM settings WHERE "key" = ?').bind('passcode').run();
    } else if (legacyPin?.value && existingHash?.value) {
      await db.prepare('DELETE FROM settings WHERE "key" = ?').bind('passcode').run();
    }

    try {
      await mergeDuplicateOrdersInDb(db);
    } catch (e: any) {
      console.error('Failed to auto-merge duplicates on init:', e);
    }

    isDbReady = true;
    lastInitError = null;
  } catch (err: any) {
    console.error('Database initialization error:', err);
    lastInitError = err?.message || String(err);
  }
}

async function getSetting(db: D1Database, key: string, defaultValue = ''): Promise<string> {
  try {
    const res = await db
      .prepare('SELECT "value" FROM settings WHERE "key" = ?')
      .bind(key)
      .first<{ value: string }>();
    return res?.value ?? defaultValue;
  } catch {
    return defaultValue;
  }
}

async function hydrateAppointments(db: D1Database, rows: any[]): Promise<any[]> {
  if (!rows || rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');

  try {
    const { results: allSessions } = await db
      .prepare(
        `SELECT * FROM appointment_sessions WHERE appointment_id IN (${placeholders}) ORDER BY session_date ASC, session_time ASC`
      )
      .bind(...ids)
      .all();
    const sessionsMap: Record<number, any[]> = {};
    for (const s of (allSessions || []) as any[]) {
      if (!sessionsMap[s.appointment_id]) sessionsMap[s.appointment_id] = [];
      sessionsMap[s.appointment_id].push(s);
    }

    const { results: allServices } = await db
      .prepare(`SELECT * FROM appointment_services WHERE appointment_id IN (${placeholders}) ORDER BY id ASC`)
      .bind(...ids)
      .all();
    const servicesMap: Record<number, any[]> = {};
    for (const s of (allServices || []) as any[]) {
      if (!servicesMap[s.appointment_id]) servicesMap[s.appointment_id] = [];
      servicesMap[s.appointment_id].push(s);
    }

    const { results: allCholis } = await db
      .prepare(`SELECT * FROM appointment_cholis WHERE appointment_id IN (${placeholders}) ORDER BY id ASC`)
      .bind(...ids)
      .all();
    const cholisMap: Record<number, any[]> = {};
    for (const ch of (allCholis || []) as any[]) {
      if (!cholisMap[ch.appointment_id]) cholisMap[ch.appointment_id] = [];
      cholisMap[ch.appointment_id].push(ch);
    }

    for (const r of rows) {
      r.sessions = sessionsMap[r.id] || [];
      r.services = servicesMap[r.id] || [];
      r.cholis = cholisMap[r.id] || [];
    }
  } catch (err) {
    console.error('Failed to hydrate appointments:', err);
  }
  return rows;
}

type AppointmentCholiInput = {
  choli_id?: number | null;
  choli_name: string;
  rent_price?: number;
  deposit_amount?: number;
  return_date?: string;
};

async function releaseWardrobeCholisForBride(
  db: D1Database,
  choliIds: number[],
  customerName: string,
  customerPhone: string
) {
  if (!choliIds.length) return;
  const targetPhone = normalizePhoneDigits(customerPhone);
  const targetName = customerName.trim().toLowerCase();

  for (const choliId of choliIds) {
    if (!Number.isInteger(choliId) || choliId <= 0) continue;
    const row = await db
      .prepare('SELECT id, status, rented_to, rented_phone FROM cholis WHERE id = ?')
      .bind(choliId)
      .first<{ id: number; status: string; rented_to: string; rented_phone: string }>();
    if (!row || row.status !== 'rented') continue;

    const rowPhone = normalizePhoneDigits(row.rented_phone || '');
    const rowName = String(row.rented_to || '').trim().toLowerCase();
    const matchesBride =
      (targetPhone && rowPhone && rowPhone === targetPhone) ||
      (targetName && rowName && rowName === targetName);
    if (matchesBride) {
      await db
        .prepare("UPDATE cholis SET status = 'available', rented_to = '', rented_phone = '', return_date = '' WHERE id = ?")
        .bind(choliId)
        .run();
    }
  }
}

type CholiReservation = {
  appointment_id: number;
  choli_id: number;
  choli_name: string;
  customer_name: string;
  customer_phone: string;
  start_date: string;
  end_date: string;
  return_date: string;
  appointment_status: string;
};

function dateRangesOverlap(startA: string, endA: string, startB: string, endB: string): boolean {
  if (!startA || !endA || !startB || !endB) return false;
  return startA <= endB && endA >= startB;
}

async function getCholiReservationsMap(
  db: D1Database,
  choliIds?: number[],
  options?: { upcomingOnly?: boolean; excludeAppointmentId?: number | null }
): Promise<Record<number, CholiReservation[]>> {
  const map: Record<number, CholiReservation[]> = {};
  try {
    let where = "WHERE ac.choli_id IS NOT NULL AND a.status != 'cancelled'";
    const params: any[] = [];

    if (choliIds && choliIds.length > 0) {
      const validIds = choliIds.filter((n) => Number.isInteger(n) && n > 0);
      if (validIds.length === 0) return map;
      where += ` AND ac.choli_id IN (${validIds.map(() => '?').join(',')})`;
      params.push(...validIds);
    }

    if (options?.excludeAppointmentId && Number.isInteger(options.excludeAppointmentId)) {
      where += ' AND a.id != ?';
      params.push(options.excludeAppointmentId);
    }

    const { results } = await db
      .prepare(`
        SELECT
          ac.appointment_id,
          ac.choli_id,
          ac.choli_name,
          ac.return_date,
          a.customer_name,
          a.customer_phone,
          a.appointment_date,
          a.status as appointment_status,
          (SELECT MIN(s.session_date) FROM appointment_sessions s WHERE s.appointment_id = a.id) as min_session_date,
          (SELECT MAX(s.session_date) FROM appointment_sessions s WHERE s.appointment_id = a.id) as max_session_date
        FROM appointment_cholis ac
        JOIN appointments a ON ac.appointment_id = a.id
        ${where}
        ORDER BY a.appointment_date ASC, ac.id ASC
      `)
      .bind(...params)
      .all();

    const today = getIstToday();
    for (const r of (results || []) as any[]) {
      const choliId = Number(r.choli_id);
      if (!Number.isInteger(choliId) || choliId <= 0) continue;

      const candidateStarts = [r.min_session_date, r.appointment_date].filter((d) => isValidDateStr(d)).sort();
      const startDate = candidateStarts[0] || today;
      const candidateMax = [r.max_session_date, r.appointment_date].filter((d) => isValidDateStr(d)).sort();
      const maxSessionDate = candidateMax[candidateMax.length - 1] || startDate;
      let endDate = isValidDateStr(r.return_date) ? r.return_date : addDaysToDateStr(maxSessionDate, 1);
      if (endDate < startDate) endDate = startDate;

      if (options?.upcomingOnly && endDate < today) continue;

      if (!map[choliId]) map[choliId] = [];
      map[choliId].push({
        appointment_id: Number(r.appointment_id),
        choli_id: choliId,
        choli_name: String(r.choli_name || ''),
        customer_name: String(r.customer_name || ''),
        customer_phone: String(r.customer_phone || ''),
        start_date: startDate,
        end_date: endDate,
        return_date: isValidDateStr(r.return_date) ? r.return_date : endDate,
        appointment_status: String(r.appointment_status || 'confirmed'),
      });
    }

    for (const key of Object.keys(map)) {
      map[Number(key)].sort((a, b) => a.start_date.localeCompare(b.start_date) || a.end_date.localeCompare(b.end_date));
    }
  } catch (err) {
    console.error('Failed to build choli reservations map:', err);
  }
  return map;
}

async function saveAppointmentCholis(
  db: D1Database,
  appointmentId: number,
  cholis: AppointmentCholiInput[],
  customerName: string,
  customerPhone: string,
  autoRent: boolean,
  apptStatus: string,
  startDate: string,
  defaultReturnDate: string
) {
  const seen = new Set<string>();
  const shouldMarkRented = autoRent && apptStatus !== 'cancelled' && apptStatus !== 'completed';
  const today = getIstToday();
  const effectiveStart = isValidDateStr(startDate) ? startDate : today;

  for (const item of cholis) {
    if (!item) continue;
    const rawId = item.choli_id !== undefined && item.choli_id !== null ? Number(item.choli_id) : null;
    const choliId = rawId && Number.isInteger(rawId) && rawId > 0 ? rawId : null;
    const name = String(item.choli_name || '').trim();
    if (!name) continue;

    const dedupeKey = choliId ? `id_${choliId}` : `name_${name.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rentPrice = Math.max(0, Number(item.rent_price) || 0);
    const depositAmount = Math.max(0, Number(item.deposit_amount) || 0);
    const returnDate = isValidDateStr(item.return_date)
      ? item.return_date
      : isValidDateStr(defaultReturnDate)
      ? defaultReturnDate
      : '';

    await db
      .prepare(`
        INSERT INTO appointment_cholis (appointment_id, choli_id, choli_name, rent_price, deposit_amount, return_date)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .bind(appointmentId, choliId, name, rentPrice, depositAmount, returnDate)
      .run();

    // Only immediately flip live status to 'rented' if the booking window is active today.
    // Future wedding bookings stay Available today while showing under Upcoming Bookings!
    const isActiveToday = effectiveStart <= today && (!returnDate || returnDate >= today);
    if (shouldMarkRented && choliId && isActiveToday) {
      await db
        .prepare("UPDATE cholis SET status = 'rented', rented_to = ?, rented_phone = ?, return_date = ? WHERE id = ?")
        .bind(customerName, customerPhone, returnDate, choliId)
        .run();
    }
  }
}

// ─────────────────────────────────────────────
// MIDDLEWARE: DB INIT & SERVER-SIDE AUTH GUARD
// ─────────────────────────────────────────────
const PUBLIC_API_PATHS = new Set([
  '/api/public-profile',
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
]);

app.use('/api/*', async (c, next) => {
  const db = c.env?.DB;
  if (!db) {
    return c.json({ error: 'Database binding DB is not configured.' }, 500);
  }
  await ensureDbInitialized(db);

  if (!PUBLIC_API_PATHS.has(c.req.path)) {
    const authHeader = c.req.header('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sessionSecret = await getSessionSecret(db, c.env);
    if (!verifySessionToken(token, sessionSecret)) {
      return c.json({ error: 'Unauthorized. Please unlock with your PIN.' }, 401);
    }
  }

  await next();
});

// ─────────────────────────────────────────────
// 0. PUBLIC LOCK-SCREEN PROFILE & AUTH ROUTES
// ─────────────────────────────────────────────
app.get('/api/public-profile', async (c) => {
  const db = c.env.DB;
  const parlourName = await getSetting(db, 'parlour_name', 'Vrunda Beauty Parlour');
  return c.json({ parlourName });
});

app.get('/api/auth/status', async (c) => {
  const db = c.env.DB;
  const envPin = getAdminPin(c.env);
  if (envPin) {
    return c.json({ needsSetup: false, envManaged: true });
  }
  const storedHash = await getSetting(db, 'passcode_hash', '');
  return c.json({ needsSetup: !storedHash, envManaged: false });
});

app.post('/api/auth/setup', async (c) => {
  const db = c.env.DB;
  const envPin = getAdminPin(c.env);
  if (envPin) {
    return c.json({ error: 'PIN is managed by server environment configuration.' }, 403);
  }

  const existingHash = await getSetting(db, 'passcode_hash', '');
  if (existingHash) {
    return c.json({ error: 'Owner PIN is already configured. Please unlock instead.' }, 409);
  }

  const body = await c.req.json<{ pin?: string }>().catch(() => ({} as { pin?: string }));
  const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
  if (!isValidPin(pin)) {
    return c.json({ error: 'PIN must be 4 to 6 digits.' }, 400);
  }

  await db
    .prepare('INSERT OR REPLACE INTO settings ("key", "value") VALUES (?, ?)')
    .bind('passcode_hash', hashPin(pin))
    .run();

  const sessionSecret = await getSessionSecret(db, c.env);
  return c.json({ success: true, token: signSessionToken(sessionSecret) }, 201);
});

app.post('/api/auth/login', async (c) => {
  const clientKey = getClientKey(c);
  const limit = checkRateLimit(clientKey);
  if (!limit.allowed) {
    return c.json(
      { success: false, message: `Too many attempts. Try again in ${limit.retryAfterSec}s.` },
      429
    );
  }

  const body = await c.req.json<{ pin?: string }>().catch(() => ({} as { pin?: string }));
  const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
  if (!pin) {
    return c.json({ success: false, message: 'PIN is required.' }, 400);
  }

  const envPin = getAdminPin(c.env);
  let isValid = false;

  if (envPin) {
    isValid = safeEqualStrings(pin, envPin);
  } else {
    const storedHash = await getSetting(c.env.DB, 'passcode_hash', '');
    if (!storedHash) {
      return c.json({ success: false, needsSetup: true, message: 'Please create an owner PIN first.' }, 400);
    }
    isValid = verifyPinHash(pin, storedHash);
  }

  if (isValid) {
    clearFailedAttempts(clientKey);
    const sessionSecret = await getSessionSecret(c.env.DB, c.env);
    return c.json({ success: true, token: signSessionToken(sessionSecret) });
  }

  recordFailedAttempt(clientKey);
  return c.json({ success: false, message: 'Incorrect PIN. Please try again.' }, 401);
});

// ─────────────────────────────────────────────
// 1. DB STATUS (PROTECTED)
// ─────────────────────────────────────────────
app.get('/api/db/status', async (c) => {
  const db = c.env.DB;
  const tablesRes = await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const servicesCount = await db.prepare('SELECT COUNT(*) as c FROM services WHERE is_active = 1').first<{ c: number }>();
  const apptsCount = await db.prepare('SELECT COUNT(*) as c FROM appointments').first<{ c: number }>();
  const paymentsCount = await db.prepare('SELECT COUNT(*) as c FROM payments').first<{ c: number }>();
  const cholisCount = await db.prepare('SELECT COUNT(*) as c FROM cholis').first<{ c: number }>();

  return c.json({
    status: 'ok',
    isDbReady,
    lastInitError,
    tables: (tablesRes.results || []).map((t: any) => t.name),
    counts: {
      services: servicesCount?.c ?? 0,
      appointments: apptsCount?.c ?? 0,
      payments: paymentsCount?.c ?? 0,
      cholis: cholisCount?.c ?? 0,
    },
  });
});

// ─────────────────────────────────────────────
// 2. DASHBOARD METRICS (IST TIMEZONE & ACCURATE CASHFLOW)
// ─────────────────────────────────────────────
app.get('/api/dashboard', async (c) => {
  const db = c.env.DB;
  const requestedDate = c.req.query('date');
  const today = isValidDateStr(requestedDate) ? requestedDate : getIstToday();
  const currentMonth = today.slice(0, 7);

  // Actual cashflow collected today (from payments table + legacy rows without payment records)
  const pToday = await db
    .prepare(`
      SELECT COALESCE(SUM(p.amount), 0) as s
      FROM payments p
      JOIN appointments a ON p.appointment_id = a.id
      WHERE substr(p.payment_date, 1, 10) = ? AND a.status != 'cancelled'
    `)
    .bind(today)
    .first<{ s: number }>();

  const legacyToday = await db
    .prepare(`
      SELECT COALESCE(SUM(a.paid_amount), 0) as s
      FROM appointments a
      WHERE a.appointment_date = ? AND a.status != 'cancelled' AND a.paid_amount > 0
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.appointment_id = a.id)
    `)
    .bind(today)
    .first<{ s: number }>();

  const todayCollected = Number(pToday?.s ?? 0) + Number(legacyToday?.s ?? 0);

  // Today's active orders count (including multi-day bridal sessions scheduled today)
  const todayStats = await db
    .prepare(`
      SELECT
        COUNT(*) as count,
        COALESCE(SUM(CASE WHEN appointment_date = ? THEN total_amount ELSE 0 END), 0) as expected
      FROM appointments
      WHERE status != 'cancelled'
        AND (appointment_date = ? OR id IN (SELECT appointment_id FROM appointment_sessions WHERE session_date = ?))
    `)
    .bind(today, today, today)
    .first<{ count: number; expected: number }>();

  // Month cashflow collected
  const pMonth = await db
    .prepare(`
      SELECT COALESCE(SUM(p.amount), 0) as s
      FROM payments p
      JOIN appointments a ON p.appointment_id = a.id
      WHERE substr(p.payment_date, 1, 7) = ? AND a.status != 'cancelled'
    `)
    .bind(currentMonth)
    .first<{ s: number }>();

  const legacyMonth = await db
    .prepare(`
      SELECT COALESCE(SUM(a.paid_amount), 0) as s
      FROM appointments a
      WHERE substr(a.appointment_date, 1, 7) = ? AND a.status != 'cancelled' AND a.paid_amount > 0
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.appointment_id = a.id)
    `)
    .bind(currentMonth)
    .first<{ s: number }>();

  const monthRevenue = Number(pMonth?.s ?? 0) + Number(legacyMonth?.s ?? 0);

  const monthCount = await db
    .prepare(`SELECT COUNT(*) as count FROM appointments WHERE substr(appointment_date, 1, 7) = ? AND status != 'cancelled'`)
    .bind(currentMonth)
    .first<{ count: number }>();

  // Pending payments across all active orders
  const pendingPayments = await db
    .prepare(`
      SELECT
        COUNT(*) as count,
        COALESCE(SUM(MAX(0, total_amount - COALESCE(paid_amount, 0))), 0) as pending_amount
      FROM appointments
      WHERE (payment_status = 'pending' OR payment_status = 'partial' OR COALESCE(paid_amount, 0) < total_amount)
        AND status != 'cancelled'
    `)
    .first<{ count: number; pending_amount: number }>();

  // Today's & Month's Expenses
  const expTodayRow = await db
    .prepare('SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE expense_date = ?')
    .bind(today)
    .first<{ s: number }>();
  const expMonthRow = await db
    .prepare('SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE substr(expense_date, 1, 7) = ?')
    .bind(currentMonth)
    .first<{ s: number }>();

  const todayExpenses = Number(expTodayRow?.s ?? 0);
  const monthExpenses = Number(expMonthRow?.s ?? 0);
  const monthNetProfit = monthRevenue - monthExpenses;

  // Today's schedule
  const todayAppointments = await db
    .prepare(`
      SELECT
        a.id,
        a.customer_name,
        a.customer_phone,
        a.appointment_date,
        a.appointment_time,
        a.total_amount,
        COALESCE(a.paid_amount, 0) as paid_amount,
        MAX(0, a.total_amount - COALESCE(a.paid_amount, 0)) as due_amount,
        a.status,
        a.payment_status,
        a.notes,
        COALESCE(a.is_bridal, 0) as is_bridal,
        a.staff_id,
        COALESCE(a.staff_name, '') as staff_name,
        COALESCE(GROUP_CONCAT(s.service_name, ', '), '') as services_list
      FROM appointments a
      LEFT JOIN appointment_services s ON a.id = s.appointment_id
      WHERE a.appointment_date = ? OR a.id IN (SELECT appointment_id FROM appointment_sessions WHERE session_date = ?)
      GROUP BY a.id
      ORDER BY a.appointment_time ASC
    `)
    .bind(today, today)
    .all();

  const todayList = await hydrateAppointments(db, (todayAppointments.results || []) as any[]);

  return c.json({
    today,
    todayCount: todayStats?.count ?? 0,
    todayCollected,
    todayExpected: todayStats?.expected ?? 0,
    todayExpenses,
    monthRevenue,
    monthExpenses,
    monthNetProfit,
    monthCount: monthCount?.count ?? 0,
    pendingPaymentsCount: pendingPayments?.count ?? 0,
    pendingPaymentsAmount: pendingPayments?.pending_amount ?? 0,
    todayAppointments: todayList,
  });
});

// ─────────────────────────────────────────────
// 3. APPOINTMENTS LIST WITH REAL SERVER PAGINATION
// ─────────────────────────────────────────────
app.get('/api/appointments', async (c) => {
  try {
    const db = c.env.DB;
    const filter = c.req.query('filter') || 'all';
    const search = (c.req.query('search') || '').trim();
    const date = c.req.query('date') || '';
    const page = Math.max(1, Number(c.req.query('page')) || 1);
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit')) || 10));
    const offset = (page - 1) * limit;
    const today = getIstToday();

    let whereClause = 'WHERE 1=1';
    const params: any[] = [];

    if (date && isValidDateStr(date)) {
      whereClause += ' AND (a.appointment_date = ? OR a.id IN (SELECT appointment_id FROM appointment_sessions WHERE session_date = ?))';
      params.push(date, date);
    } else if (filter === 'today') {
      whereClause += ' AND (a.appointment_date = ? OR a.id IN (SELECT appointment_id FROM appointment_sessions WHERE session_date = ?))';
      params.push(today, today);
    } else if (filter === 'upcoming') {
      whereClause +=
        " AND (a.appointment_date >= ? OR a.id IN (SELECT appointment_id FROM appointment_sessions WHERE session_date >= ?)) AND a.status != 'completed' AND a.status != 'cancelled'";
      params.push(today, today);
    } else if (filter === 'completed') {
      whereClause += " AND a.status = 'completed'";
    } else if (filter === 'cancelled') {
      whereClause += " AND a.status = 'cancelled'";
    } else if (filter === 'partial') {
      whereClause +=
        " AND (a.payment_status = 'partial' OR (a.paid_amount > 0 AND a.paid_amount < a.total_amount)) AND a.status != 'cancelled'";
    } else if (filter === 'unpaid') {
      whereClause += " AND (a.payment_status = 'pending' OR a.paid_amount = 0) AND a.status != 'cancelled'";
    } else if (filter === 'paid') {
      whereClause += " AND (a.payment_status = 'paid' OR (a.paid_amount >= a.total_amount AND a.total_amount > 0)) AND a.status != 'cancelled'";
    } else if (filter === 'pending_payment') {
      whereClause +=
        " AND (a.payment_status = 'pending' OR a.payment_status = 'partial' OR a.paid_amount < a.total_amount) AND a.status != 'cancelled'";
    }

    if (search) {
      whereClause += ' AND (a.customer_name LIKE ? OR a.customer_phone LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }

    const countRow = await db
      .prepare(`SELECT COUNT(*) as total FROM appointments a ${whereClause}`)
      .bind(...params)
      .first<{ total: number }>();
    const total = Number(countRow?.total ?? 0);

    let dataQuery = `
      SELECT
        a.id,
        a.customer_name,
        a.customer_phone,
        a.appointment_date,
        a.appointment_time,
        a.total_amount,
        COALESCE(a.paid_amount, 0) as paid_amount,
        MAX(0, a.total_amount - COALESCE(a.paid_amount, 0)) as due_amount,
        a.status,
        a.payment_status,
        a.notes,
        COALESCE(a.is_bridal, 0) as is_bridal,
        a.staff_id,
        COALESCE(a.staff_name, '') as staff_name,
        COALESCE(GROUP_CONCAT(s.service_name, ', '), '') as services_list
      FROM appointments a
      LEFT JOIN appointment_services s ON a.id = s.appointment_id
      ${whereClause}
      GROUP BY a.id
    `;

    const queryParams = [...params];
    if (date && isValidDateStr(date)) {
      dataQuery += ' ORDER BY a.appointment_time ASC';
    } else {
      dataQuery += ' ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC LIMIT ? OFFSET ?';
      queryParams.push(limit, offset);
    }

    const { results } = await db.prepare(dataQuery).bind(...queryParams).all();
    const items = await hydrateAppointments(db, (results || []) as any[]);

    // Check if any duplicate active bookings exist in DB
    const dupRow = await db
      .prepare(`
        SELECT COUNT(*) as c FROM (
          SELECT LOWER(TRIM(customer_name)), customer_phone, appointment_date, appointment_time
          FROM appointments
          WHERE status != 'cancelled'
          GROUP BY LOWER(TRIM(customer_name)), customer_phone, appointment_date, appointment_time
          HAVING COUNT(*) > 1
        )
      `)
      .first<{ c: number }>();

    const totalPages = date ? 1 : Math.max(1, Math.ceil(total / limit));

    return c.json({
      items,
      total,
      page: date ? 1 : page,
      limit,
      totalPages,
      hasDuplicates: Number(dupRow?.c ?? 0) > 0,
    });
  } catch (err: any) {
    console.error('Failed to fetch appointments', err);
    return c.json({ items: [], total: 0, page: 1, limit: 10, totalPages: 1, hasDuplicates: false }, 500);
  }
});

// ─────────────────────────────────────────────
// 3B. CALENDAR DATE-WISE SUMMARY
// ─────────────────────────────────────────────
app.get('/api/calendar-summary', async (c) => {
  try {
    const db = c.env.DB;
    const rawMonth = c.req.query('month');
    const month = isValidMonthStr(rawMonth) ? rawMonth : getIstToday().slice(0, 7);
    const pattern = `${month}%`;

    const { results } = await db
      .prepare(`
        SELECT
          appointment_date,
          COUNT(*) as total_orders,
          SUM(total_amount) as total_amount,
          SUM(paid_amount) as total_paid,
          SUM(MAX(0, total_amount - paid_amount)) as total_due
        FROM appointments
        WHERE appointment_date LIKE ? AND status != 'cancelled'
        GROUP BY appointment_date
      `)
      .bind(pattern)
      .all();

    const { results: cancelledRows } = await db
      .prepare(`
        SELECT appointment_date, COUNT(*) as cancelled_count
        FROM appointments
        WHERE appointment_date LIKE ? AND status = 'cancelled'
        GROUP BY appointment_date
      `)
      .bind(pattern)
      .all();

    let sessionRows: any[] = [];
    try {
      const sessRes = await db
        .prepare(`
          SELECT s.session_date, COUNT(*) as session_count
          FROM appointment_sessions s
          JOIN appointments a ON s.appointment_id = a.id
          WHERE s.session_date LIKE ? AND a.status != 'cancelled' AND s.session_date != a.appointment_date
          GROUP BY s.session_date
        `)
        .bind(pattern)
        .all();
      sessionRows = sessRes.results || [];
    } catch {}

    const summaryMap: Record<string, any> = {};
    for (const row of (results || []) as any[]) {
      summaryMap[row.appointment_date] = {
        total_orders: Number(row.total_orders || 0),
        total_amount: Number(row.total_amount || 0),
        total_paid: Number(row.total_paid || 0),
        total_due: Number(row.total_due || 0),
        cancelled_count: 0,
      };
    }

    for (const sRow of sessionRows) {
      const d = sRow.session_date;
      if (!summaryMap[d]) {
        summaryMap[d] = {
          total_orders: Number(sRow.session_count || 0),
          total_amount: 0,
          total_paid: 0,
          total_due: 0,
          cancelled_count: 0,
        };
      } else {
        summaryMap[d].total_orders += Number(sRow.session_count || 0);
      }
    }

    for (const row of (cancelledRows || []) as any[]) {
      if (!summaryMap[row.appointment_date]) {
        summaryMap[row.appointment_date] = {
          total_orders: 0,
          total_amount: 0,
          total_paid: 0,
          total_due: 0,
          cancelled_count: Number(row.cancelled_count || 0),
        };
      } else {
        summaryMap[row.appointment_date].cancelled_count = Number(row.cancelled_count || 0);
      }
    }

    return c.json({ month, summary: summaryMap });
  } catch (err: any) {
    console.error('Failed to get calendar summary:', err);
    return c.json({ error: 'Failed to load calendar summary' }, 500);
  }
});

// ─────────────────────────────────────────────
// 4. CREATE APPOINTMENT
// ─────────────────────────────────────────────
app.post('/api/appointments', async (c) => {
  const db = c.env.DB;
  const data = await c.req.json<{
    customer_name: string;
    customer_phone: string;
    appointment_date: string;
    appointment_time: string;
    services?: { id?: number; name: string; price: number }[];
    total_amount: number;
    advance_amount?: number;
    payment_method?: string;
    payment_note?: string;
    status?: string;
    payment_status?: string;
    notes?: string;
    is_bridal?: boolean | number;
    staff_id?: number | null;
    sessions?: {
      session_title: string;
      session_date: string;
      session_time: string;
      services_list?: string;
    }[];
    cholis?: AppointmentCholiInput[];
    auto_rent_cholis?: boolean;
  }>();

  const customerName = String(data.customer_name || '').trim();
  const customerPhone = String(data.customer_phone || '').trim();
  if (!customerName || !customerPhone || !isValidDateStr(data.appointment_date) || !data.appointment_time) {
    return c.json({ error: 'Please fill in customer name, phone, valid date, and time.' }, 400);
  }

  const total = Number(data.total_amount);
  const advance = Number(data.advance_amount || 0);
  if (!Number.isFinite(total) || total < 0 || !Number.isFinite(advance) || advance < 0) {
    return c.json({ error: 'Amounts must be valid non-negative numbers.' }, 400);
  }

  // Prevent rapid double-tap duplicate creation
  const recentDup = await db
    .prepare(`
      SELECT id, paid_amount, total_amount, payment_status
      FROM appointments
      WHERE LOWER(TRIM(customer_name)) = LOWER(TRIM(?))
        AND customer_phone = ?
        AND appointment_date = ?
        AND appointment_time = ?
        AND status != 'cancelled'
        AND created_at >= datetime('now', '-30 seconds')
      ORDER BY id DESC LIMIT 1
    `)
    .bind(customerName, customerPhone, data.appointment_date, data.appointment_time)
    .first<any>();

  if (recentDup) {
    return c.json(
      {
        success: true,
        id: recentDup.id,
        paid_amount: Number(recentDup.paid_amount) || 0,
        due_amount: Math.max(0, (Number(recentDup.total_amount) || 0) - (Number(recentDup.paid_amount) || 0)),
        payment_status: recentDup.payment_status,
        deduplicated: true,
      },
      200
    );
  }

  const is_bridal = data.is_bridal ? 1 : 0;
  const status = data.status && VALID_APPT_STATUSES.has(data.status) ? data.status : 'confirmed';
  const notes = String(data.notes || '').trim();
  const nowIst = getIstTimestamp();

  let staff_id: number | null = null;
  let staff_name = '';
  if (data.staff_id !== undefined && data.staff_id !== null && Number(data.staff_id) > 0) {
    const sid = Number(data.staff_id);
    if (Number.isInteger(sid)) {
      const staffRow = await db
        .prepare('SELECT id, name FROM staff WHERE id = ? AND is_active = 1')
        .bind(sid)
        .first<{ id: number; name: string }>();
      if (staffRow) {
        staff_id = staffRow.id;
        staff_name = staffRow.name;
      }
    }
  }

  let paid_amount = 0;
  let payment_status = 'pending';

  if (advance > 0) {
    paid_amount = advance;
    payment_status = advance >= total && total > 0 ? 'paid' : 'partial';
  } else if (data.payment_status === 'paid' || data.payment_status?.startsWith('paid_')) {
    paid_amount = total;
    payment_status = 'paid';
  }

  const result = await db
    .prepare(`
      INSERT INTO appointments (customer_name, customer_phone, appointment_date, appointment_time, total_amount, paid_amount, status, payment_status, notes, is_bridal, staff_id, staff_name, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      customerName,
      customerPhone,
      data.appointment_date,
      data.appointment_time,
      total,
      paid_amount,
      status,
      payment_status,
      notes,
      is_bridal,
      staff_id,
      staff_name,
      nowIst
    )
    .run();

  const appointmentId = result.meta.last_row_id;

  if (data.services && Array.isArray(data.services) && appointmentId) {
    const seenServices = new Set<string>();
    for (const s of data.services) {
      if (!s || !s.name) continue;
      const key = `${s.id || ''}_${s.name.trim().toLowerCase()}`;
      if (seenServices.has(key)) continue;
      seenServices.add(key);

      await db
        .prepare('INSERT INTO appointment_services (appointment_id, service_id, service_name, price) VALUES (?, ?, ?, ?)')
        .bind(appointmentId, s.id || null, s.name.trim(), Math.max(0, Number(s.price) || 0))
        .run();
    }
  }

  if (data.sessions && Array.isArray(data.sessions) && appointmentId) {
    for (let i = 0; i < data.sessions.length; i++) {
      const sess = data.sessions[i];
      if (!sess || !isValidDateStr(sess.session_date)) continue;
      await db
        .prepare(`
          INSERT INTO appointment_sessions (appointment_id, session_title, session_date, session_time, services_list, status)
          VALUES (?, ?, ?, ?, ?, 'confirmed')
        `)
        .bind(
          appointmentId,
          (sess.session_title || `Day ${i + 1}`).trim(),
          sess.session_date,
          sess.session_time || data.appointment_time,
          (sess.services_list || '').trim()
        )
        .run();
    }
  }

  if (data.cholis && Array.isArray(data.cholis) && data.cholis.length > 0 && appointmentId) {
    const validSessionDates = (data.sessions || [])
      .map((s) => s.session_date)
      .filter((d) => isValidDateStr(d))
      .sort();
    const firstDate = validSessionDates.length > 0 ? validSessionDates[0] : data.appointment_date;
    const lastDate = validSessionDates.length > 0 ? validSessionDates[validSessionDates.length - 1] : data.appointment_date;
    const defaultReturnDate = addDaysToDateStr(lastDate, 1);
    await saveAppointmentCholis(
      db,
      appointmentId,
      data.cholis,
      customerName,
      customerPhone,
      data.auto_rent_cholis !== false,
      status,
      firstDate,
      defaultReturnDate
    );
  }

  if (appointmentId && paid_amount > 0) {
    const rawMethod = (data.payment_method || 'cash').toLowerCase();
    const pMethod = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'cash';
    const pNote =
      (data.payment_note || '').trim() ||
      (paid_amount < total ? (is_bridal ? 'Bridal booking advance' : 'Advance booking deposit') : 'Full payment on booking');
    await db
      .prepare('INSERT INTO payments (appointment_id, amount, payment_method, note, payment_date) VALUES (?, ?, ?, ?, ?)')
      .bind(appointmentId, paid_amount, pMethod, pNote, nowIst)
      .run();
  }

  return c.json(
    {
      success: true,
      id: appointmentId,
      paid_amount,
      due_amount: Math.max(0, total - paid_amount),
      payment_status,
    },
    201
  );
});

// ─────────────────────────────────────────────
// 4B. FULL EDIT APPOINTMENT (RESCHEDULE / SERVICES / BILL)
// ─────────────────────────────────────────────
app.put('/api/appointments/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid appointment ID' }, 400);
    const db = c.env.DB;

    const existing = await db
      .prepare('SELECT id, customer_name, customer_phone, paid_amount, status FROM appointments WHERE id = ?')
      .bind(id)
      .first<{ id: number; customer_name: string; customer_phone: string; paid_amount: number; status: string }>();
    if (!existing) return c.json({ error: 'Appointment not found' }, 404);

    const data = await c.req.json<{
      customer_name: string;
      customer_phone: string;
      appointment_date: string;
      appointment_time: string;
      total_amount: number;
      notes?: string;
      is_bridal?: boolean | number;
      staff_id?: number | null;
      services?: { id?: number; name: string; price: number }[];
      sessions?: {
        session_title: string;
        session_date: string;
        session_time: string;
        services_list?: string;
      }[];
      cholis?: AppointmentCholiInput[];
      auto_rent_cholis?: boolean;
    }>();

    const customerName = String(data.customer_name || '').trim();
    const customerPhone = String(data.customer_phone || '').trim();
    const total = Number(data.total_amount);

    if (!customerName || !customerPhone || !isValidDateStr(data.appointment_date) || !data.appointment_time) {
      return c.json({ error: 'Missing required fields' }, 400);
    }
    if (!Number.isFinite(total) || total < 0) {
      return c.json({ error: 'Total amount must be a valid non-negative number.' }, 400);
    }

    const paid = Number(existing.paid_amount || 0);
    const newPaymentStatus = paid >= total && total > 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
    const is_bridal = data.is_bridal ? 1 : 0;

    let staff_id: number | null = null;
    let staff_name = '';
    if (data.staff_id !== undefined && data.staff_id !== null && Number(data.staff_id) > 0) {
      const sid = Number(data.staff_id);
      if (Number.isInteger(sid)) {
        const staffRow = await db
          .prepare('SELECT id, name FROM staff WHERE id = ?')
          .bind(sid)
          .first<{ id: number; name: string }>();
        if (staffRow) {
          staff_id = staffRow.id;
          staff_name = staffRow.name;
        }
      }
    }

    await db
      .prepare(`
        UPDATE appointments
        SET customer_name = ?, customer_phone = ?, appointment_date = ?, appointment_time = ?,
            total_amount = ?, payment_status = ?, notes = ?, is_bridal = ?, staff_id = ?, staff_name = ?, updated_at = ?
        WHERE id = ?
      `)
      .bind(
        customerName,
        customerPhone,
        data.appointment_date,
        data.appointment_time,
        total,
        newPaymentStatus,
        String(data.notes || '').trim(),
        is_bridal,
        staff_id,
        staff_name,
        getIstTimestamp(),
        id
      )
      .run();

    // Replace services if provided
    if (Array.isArray(data.services)) {
      await db.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').bind(id).run();
      const seen = new Set<string>();
      for (const s of data.services) {
        if (!s || !s.name) continue;
        const key = `${s.id || ''}_${s.name.trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await db
          .prepare('INSERT INTO appointment_services (appointment_id, service_id, service_name, price) VALUES (?, ?, ?, ?)')
          .bind(id, s.id || null, s.name.trim(), Math.max(0, Number(s.price) || 0))
          .run();
      }
    }

    // Replace sessions if provided
    if (data.sessions !== undefined) {
      await db.prepare('DELETE FROM appointment_sessions WHERE appointment_id = ?').bind(id).run();
      if (Array.isArray(data.sessions)) {
        for (let i = 0; i < data.sessions.length; i++) {
          const sess = data.sessions[i];
          if (!sess || !isValidDateStr(sess.session_date)) continue;
          await db
            .prepare(`
              INSERT INTO appointment_sessions (appointment_id, session_title, session_date, session_time, services_list, status)
              VALUES (?, ?, ?, ?, ?, 'confirmed')
            `)
            .bind(
              id,
              (sess.session_title || `Day ${i + 1}`).trim(),
              sess.session_date,
              sess.session_time || data.appointment_time,
              (sess.services_list || '').trim()
            )
            .run();
        }
      }
    }

    // Replace bridal cholis if provided
    if (data.cholis !== undefined) {
      const { results: prevCholis } = await db
        .prepare('SELECT choli_id FROM appointment_cholis WHERE appointment_id = ? AND choli_id IS NOT NULL')
        .bind(id)
        .all();
      const prevIds = (prevCholis || []).map((r: any) => Number(r.choli_id)).filter((n) => Number.isInteger(n) && n > 0);
      const nextList = Array.isArray(data.cholis) ? data.cholis : [];
      const nextIds = new Set(
        nextList.map((ch) => Number(ch?.choli_id)).filter((n) => Number.isInteger(n) && n > 0)
      );
      const removedIds = prevIds.filter((cid) => !nextIds.has(cid));
      if (removedIds.length > 0) {
        await releaseWardrobeCholisForBride(db, removedIds, existing.customer_name, existing.customer_phone);
      }

      await db.prepare('DELETE FROM appointment_cholis WHERE appointment_id = ?').bind(id).run();
      if (nextList.length > 0) {
        const validSessionDates = (data.sessions || [])
          .map((s) => s.session_date)
          .filter((d) => isValidDateStr(d))
          .sort();
        const firstDate = validSessionDates.length > 0 ? validSessionDates[0] : data.appointment_date;
        const lastDate = validSessionDates.length > 0 ? validSessionDates[validSessionDates.length - 1] : data.appointment_date;
        const defaultReturnDate = addDaysToDateStr(lastDate, 1);
        await saveAppointmentCholis(
          db,
          id,
          nextList,
          customerName,
          customerPhone,
          data.auto_rent_cholis !== false,
          existing.status,
          firstDate,
          defaultReturnDate
        );
      }
    }

    return c.json({ success: true, id, payment_status: newPaymentStatus });
  } catch (err: any) {
    console.error('Failed to update appointment:', err);
    return c.json({ error: 'Failed to update appointment' }, 500);
  }
});

app.post('/api/appointments/merge-duplicates', async (c) => {
  try {
    const result = await mergeDuplicateOrdersInDb(c.env.DB);
    return c.json({ success: true, ...result });
  } catch (err: any) {
    return c.json({ error: 'Failed to merge duplicates' }, 500);
  }
});

// ─────────────────────────────────────────────
// 5. PAYMENT HISTORY & INSTALLMENTS
// ─────────────────────────────────────────────
app.get('/api/appointments/:id/payments', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid ID' }, 400);
    const db = c.env.DB;

    const appt = await db
      .prepare(`
        SELECT id, customer_name, customer_phone, appointment_date, appointment_time, total_amount, COALESCE(paid_amount, 0) as paid_amount, payment_status
        FROM appointments WHERE id = ?
      `)
      .bind(id)
      .first<any>();

    if (!appt) return c.json({ error: 'Appointment not found' }, 404);

    const { results: payments } = await db
      .prepare('SELECT * FROM payments WHERE appointment_id = ? ORDER BY payment_date ASC, id ASC')
      .bind(id)
      .all();

    const total = Number(appt.total_amount) || 0;
    const paid = Number(appt.paid_amount) || 0;
    const balanceDue = Math.max(0, total - paid);

    return c.json({ appointment: appt, payments: payments || [], total, paid, balanceDue });
  } catch {
    return c.json({ error: 'Failed to load payment history' }, 500);
  }
});

app.get('/api/appointments/:id/bill', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid ID' }, 400);
    const db = c.env.DB;

    const appt = await db
      .prepare(`
        SELECT
          a.id,
          a.customer_name,
          a.customer_phone,
          a.appointment_date,
          a.appointment_time,
          a.total_amount,
          COALESCE(a.paid_amount, 0) as paid_amount,
          MAX(0, a.total_amount - COALESCE(a.paid_amount, 0)) as due_amount,
          a.status,
          a.payment_status,
          a.notes,
          COALESCE(a.is_bridal, 0) as is_bridal,
          a.staff_id,
          COALESCE(a.staff_name, '') as staff_name,
          COALESCE(GROUP_CONCAT(s.service_name, ', '), '') as services_list
        FROM appointments a
        LEFT JOIN appointment_services s ON a.id = s.appointment_id
        WHERE a.id = ?
        GROUP BY a.id
      `)
      .bind(id)
      .first<any>();

    if (!appt) return c.json({ error: 'Appointment not found' }, 404);

    const [hydrated] = await hydrateAppointments(db, [appt]);
    const { results: payments } = await db
      .prepare('SELECT * FROM payments WHERE appointment_id = ? ORDER BY payment_date ASC, id ASC')
      .bind(id)
      .all();

    const parlourName = await getSetting(db, 'parlour_name', 'Vrunda Beauty Parlour');
    const parlourPhone = await getSetting(db, 'parlour_phone', '+91 9876543210');

    const total = Number(hydrated.total_amount) || 0;
    const paid = Number(hydrated.paid_amount) || 0;
    const balanceDue = Math.max(0, total - paid);
    const billNo = `VBP-${String(id).padStart(4, '0')}`;

    return c.json({
      billNo,
      generatedAt: getIstTimestamp(),
      parlourName,
      parlourPhone,
      appointment: hydrated,
      payments: payments || [],
      total,
      paid,
      balanceDue,
    });
  } catch (err) {
    console.error('Failed to load bill:', err);
    return c.json({ error: 'Failed to load bill details' }, 500);
  }
});

app.post('/api/appointments/:id/payments', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid ID' }, 400);
    const db = c.env.DB;

    const body = await c.req.json<{ amount: number; payment_method?: string; note?: string }>();
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return c.json({ error: 'Valid payment amount is required' }, 400);
    }

    const appt = await db
      .prepare('SELECT total_amount, paid_amount FROM appointments WHERE id = ?')
      .bind(id)
      .first<{ total_amount: number; paid_amount: number }>();
    if (!appt) return c.json({ error: 'Appointment not found' }, 404);

    const rawMethod = (body.payment_method || 'cash').toLowerCase();
    const method = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'cash';
    const totalBill = Number(appt.total_amount);
    const currentPaid = Number(appt.paid_amount || 0);
    const remainingBefore = Math.max(0, totalBill - currentPaid);
    const note = (body.note || '').trim() || (amount >= remainingBefore ? 'Final balance settlement' : 'Installment payment');
    const nowIst = getIstTimestamp();

    await db
      .prepare('INSERT INTO payments (appointment_id, amount, payment_method, note, payment_date) VALUES (?, ?, ?, ?, ?)')
      .bind(id, amount, method, note, nowIst)
      .run();

    const sumRes = await db
      .prepare('SELECT COALESCE(SUM(amount), 0) as total_paid FROM payments WHERE appointment_id = ?')
      .bind(id)
      .first<{ total_paid: number }>();

    const newTotalPaid = sumRes?.total_paid ?? currentPaid + amount;
    const newStatus = newTotalPaid >= totalBill && totalBill > 0 ? 'paid' : newTotalPaid > 0 ? 'partial' : 'pending';

    await db
      .prepare('UPDATE appointments SET paid_amount = ?, payment_status = ?, updated_at = ? WHERE id = ?')
      .bind(newTotalPaid, newStatus, nowIst, id)
      .run();

    return c.json({
      success: true,
      totalPaid: newTotalPaid,
      balanceDue: Math.max(0, totalBill - newTotalPaid),
      paymentStatus: newStatus,
    });
  } catch {
    return c.json({ error: 'Failed to record payment' }, 500);
  }
});

app.delete('/api/payments/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid ID' }, 400);
    const db = c.env.DB;

    const payment = await db
      .prepare('SELECT appointment_id FROM payments WHERE id = ?')
      .bind(id)
      .first<{ appointment_id: number }>();
    if (!payment) return c.json({ error: 'Payment not found' }, 404);

    await db.prepare('DELETE FROM payments WHERE id = ?').bind(id).run();

    const sumRes = await db
      .prepare('SELECT COALESCE(SUM(amount), 0) as total_paid FROM payments WHERE appointment_id = ?')
      .bind(payment.appointment_id)
      .first<{ total_paid: number }>();

    const appt = await db
      .prepare('SELECT total_amount FROM appointments WHERE id = ?')
      .bind(payment.appointment_id)
      .first<{ total_amount: number }>();

    const newTotalPaid = sumRes?.total_paid ?? 0;
    const totalBill = Number(appt?.total_amount || 0);
    const newStatus = newTotalPaid >= totalBill && totalBill > 0 ? 'paid' : newTotalPaid > 0 ? 'partial' : 'pending';

    await db
      .prepare('UPDATE appointments SET paid_amount = ?, payment_status = ?, updated_at = ? WHERE id = ?')
      .bind(newTotalPaid, newStatus, getIstTimestamp(), payment.appointment_id)
      .run();

    return c.json({
      success: true,
      newTotalPaid,
      balanceDue: Math.max(0, totalBill - newTotalPaid),
      paymentStatus: newStatus,
    });
  } catch {
    return c.json({ error: 'Failed to delete payment' }, 500);
  }
});

// ─────────────────────────────────────────────
// 6. QUICK PATCH & DELETE APPOINTMENT
// ─────────────────────────────────────────────
app.patch('/api/appointments/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid ID' }, 400);
    const db = c.env.DB;

    const data = await c.req.json<{ status?: string; notes?: string }>();
    const updates: string[] = [];
    const params: any[] = [];

    if (data.status !== undefined) {
      if (!VALID_APPT_STATUSES.has(data.status)) {
        return c.json({ error: 'Invalid status value' }, 400);
      }
      updates.push('status = ?');
      params.push(data.status);
    }
    if (data.notes !== undefined) {
      updates.push('notes = ?');
      params.push(String(data.notes).trim());
    }

    if (updates.length === 0) return c.json({ success: true });

    updates.push('updated_at = ?');
    params.push(getIstTimestamp());
    params.push(id);

    await db.prepare(`UPDATE appointments SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();

    if (data.status === 'cancelled') {
      const apptRow = await db
        .prepare('SELECT customer_name, customer_phone FROM appointments WHERE id = ?')
        .bind(id)
        .first<{ customer_name: string; customer_phone: string }>();
      if (apptRow) {
        const { results: linked } = await db
          .prepare('SELECT choli_id FROM appointment_cholis WHERE appointment_id = ? AND choli_id IS NOT NULL')
          .bind(id)
          .all();
        const linkedIds = (linked || []).map((r: any) => Number(r.choli_id)).filter((n) => Number.isInteger(n) && n > 0);
        if (linkedIds.length > 0) {
          await releaseWardrobeCholisForBride(db, linkedIds, apptRow.customer_name, apptRow.customer_phone);
        }
      }
    }
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to update appointment' }, 500);
  }
});

app.delete('/api/appointments/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid ID' }, 400);
    const db = c.env.DB;
    const apptRow = await db
      .prepare('SELECT customer_name, customer_phone FROM appointments WHERE id = ?')
      .bind(id)
      .first<{ customer_name: string; customer_phone: string }>();
    if (apptRow) {
      const { results: linked } = await db
        .prepare('SELECT choli_id FROM appointment_cholis WHERE appointment_id = ? AND choli_id IS NOT NULL')
        .bind(id)
        .all();
      const linkedIds = (linked || []).map((r: any) => Number(r.choli_id)).filter((n) => Number.isInteger(n) && n > 0);
      if (linkedIds.length > 0) {
        await releaseWardrobeCholisForBride(db, linkedIds, apptRow.customer_name, apptRow.customer_phone);
      }
    }
    await db.prepare('DELETE FROM payments WHERE appointment_id = ?').bind(id).run();
    await db.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').bind(id).run();
    await db.prepare('DELETE FROM appointment_sessions WHERE appointment_id = ?').bind(id).run();
    await db.prepare('DELETE FROM appointment_cholis WHERE appointment_id = ?').bind(id).run();
    await db.prepare('DELETE FROM appointments WHERE id = ?').bind(id).run();
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to delete appointment' }, 500);
  }
});

// ─────────────────────────────────────────────
// 6B. CUSTOMERS DIRECTORY & HISTORY (FOR AUTOFILL)
// ─────────────────────────────────────────────
app.get('/api/customers', async (c) => {
  try {
    const db = c.env.DB;
    const search = (c.req.query('search') || '').trim().toLowerCase();

    const { results } = await db
      .prepare(`
        SELECT customer_name, customer_phone, appointment_date, total_amount, COALESCE(paid_amount, 0) as paid_amount, status
        FROM appointments
        ORDER BY appointment_date DESC, id DESC
      `)
      .all();

    const byPhone = new Map<
      string,
      {
        customer_name: string;
        customer_phone: string;
        visit_count: number;
        total_spend: number;
        total_paid: number;
        total_due: number;
        last_visit: string;
      }
    >();

    for (const row of (results || []) as any[]) {
      const key = normalizePhoneDigits(row.customer_phone) || (row.customer_name || '').trim().toLowerCase();
      if (!key) continue;

      let entry = byPhone.get(key);
      if (!entry) {
        entry = {
          customer_name: row.customer_name,
          customer_phone: row.customer_phone,
          visit_count: 0,
          total_spend: 0,
          total_paid: 0,
          total_due: 0,
          last_visit: row.appointment_date,
        };
        byPhone.set(key, entry);
      }

      if (row.status !== 'cancelled') {
        const total = Number(row.total_amount || 0);
        const paid = Number(row.paid_amount || 0);
        entry.visit_count += 1;
        entry.total_spend += total;
        entry.total_paid += paid;
        entry.total_due += Math.max(0, total - paid);
      }
    }

    let list = Array.from(byPhone.values());
    if (search) {
      const searchDigits = search.replace(/\D/g, '');
      list = list.filter(
        (cust) =>
          cust.customer_name.toLowerCase().includes(search) ||
          cust.customer_phone.toLowerCase().includes(search) ||
          (searchDigits && normalizePhoneDigits(cust.customer_phone).includes(searchDigits))
      );
    }

    return c.json(list.slice(0, 20));
  } catch {
    return c.json([]);
  }
});

app.get('/api/customers/:phone/history', async (c) => {
  try {
    const db = c.env.DB;
    const rawPhone = decodeURIComponent(c.req.param('phone') || '');
    const digits = normalizePhoneDigits(rawPhone);
    if (!digits) return c.json({ visits: [], summary: { visits: 0, totalSpend: 0, totalPaid: 0, totalDue: 0 } });

    const { results } = await db
      .prepare(`
        SELECT
          a.id,
          a.customer_name,
          a.customer_phone,
          a.appointment_date,
          a.appointment_time,
          a.total_amount,
          COALESCE(a.paid_amount, 0) as paid_amount,
          MAX(0, a.total_amount - COALESCE(a.paid_amount, 0)) as due_amount,
          a.status,
          a.payment_status,
          a.notes,
          COALESCE(a.is_bridal, 0) as is_bridal,
          COALESCE(GROUP_CONCAT(s.service_name, ', '), '') as services_list
        FROM appointments a
        LEFT JOIN appointment_services s ON a.id = s.appointment_id
        WHERE a.customer_phone LIKE ?
        GROUP BY a.id
        ORDER BY a.appointment_date DESC, a.appointment_time DESC
      `)
      .bind(`%${digits}`)
      .all();

    const visits = await hydrateAppointments(db, (results || []) as any[]);
    let totalSpend = 0;
    let totalPaid = 0;
    let totalDue = 0;
    let activeVisits = 0;
    for (const v of visits) {
      if (v.status !== 'cancelled') {
        activeVisits++;
        totalSpend += Number(v.total_amount || 0);
        totalPaid += Number(v.paid_amount || 0);
        totalDue += Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0));
      }
    }

    return c.json({
      customerName: visits[0]?.customer_name || '',
      customerPhone: visits[0]?.customer_phone || rawPhone,
      summary: { visits: activeVisits, totalSpend, totalPaid, totalDue },
      visits,
    });
  } catch {
    return c.json({ error: 'Failed to load customer history' }, 500);
  }
});

// ─────────────────────────────────────────────
// 7. SERVICES CRUD (WITH EDIT)
// ─────────────────────────────────────────────
app.get('/api/services', async (c) => {
  try {
    const { results } = await c.env.DB.prepare('SELECT * FROM services WHERE is_active = 1 ORDER BY category, name').all();
    return c.json(results || []);
  } catch {
    return c.json({ error: 'Failed to get services' }, 500);
  }
});

app.post('/api/services', async (c) => {
  try {
    const db = c.env.DB;
    const { name, category, price, duration_minutes } = await c.req.json();
    const cleanName = String(name || '').trim();
    const numPrice = Number(price);
    const numDuration = Number(duration_minutes) || 30;

    if (!cleanName || !Number.isFinite(numPrice) || numPrice < 0) {
      return c.json({ error: 'Valid name and price are required' }, 400);
    }

    const existing = await db
      .prepare('SELECT id, is_active FROM services WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))')
      .bind(cleanName)
      .first<{ id: number; is_active: number }>();

    if (existing) {
      if (existing.is_active === 1) {
        return c.json({ error: `Service "${cleanName}" already exists in menu!` }, 409);
      }
      await db
        .prepare('UPDATE services SET is_active = 1, category = ?, price = ?, duration_minutes = ? WHERE id = ?')
        .bind(category || 'General', numPrice, numDuration, existing.id)
        .run();
      return c.json({ success: true, id: existing.id, reactivated: true }, 200);
    }

    const result = await db
      .prepare('INSERT INTO services (name, category, price, duration_minutes) VALUES (?, ?, ?, ?)')
      .bind(cleanName, category || 'General', numPrice, numDuration)
      .run();

    return c.json({ success: true, id: result.meta?.last_row_id }, 201);
  } catch (err: any) {
    if (err.message?.includes('UNIQUE constraint failed')) {
      return c.json({ error: 'A service with this name already exists in menu!' }, 409);
    }
    return c.json({ error: 'Failed to create service' }, 500);
  }
});

app.patch('/api/services/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid service ID' }, 400);
    const db = c.env.DB;

    const { name, category, price, duration_minutes } = await c.req.json();
    const cleanName = String(name || '').trim();
    const numPrice = Number(price);
    const numDuration = Number(duration_minutes) || 30;

    if (!cleanName || !Number.isFinite(numPrice) || numPrice < 0) {
      return c.json({ error: 'Valid name and price are required' }, 400);
    }

    const conflict = await db
      .prepare('SELECT id FROM services WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND is_active = 1 AND id != ?')
      .bind(cleanName, id)
      .first<{ id: number }>();
    if (conflict) {
      return c.json({ error: `Another active service named "${cleanName}" already exists.` }, 409);
    }

    await db
      .prepare('UPDATE services SET name = ?, category = ?, price = ?, duration_minutes = ? WHERE id = ?')
      .bind(cleanName, category || 'General', numPrice, numDuration, id)
      .run();

    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to update service' }, 500);
  }
});

app.delete('/api/services/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid service ID' }, 400);
    await c.env.DB.prepare('UPDATE services SET is_active = 0 WHERE id = ?').bind(id).run();
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to delete service' }, 500);
  }
});

// ─────────────────────────────────────────────
// 7B. CHOLIS & BRIDAL WARDROBE (PAGINATED + RENTAL TRACKING)
// ─────────────────────────────────────────────
app.get('/api/cholis', async (c) => {
  try {
    const db = c.env.DB;
    const category = c.req.query('category');
    const status = c.req.query('status');
    const search = (c.req.query('search') || '').trim();
    const compact = c.req.query('compact') === '1';
    const page = Math.max(1, Number(c.req.query('page')) || 1);
    const maxLimit = compact ? 200 : 48;
    const limit = Math.min(maxLimit, Math.max(1, Number(c.req.query('limit')) || (compact ? 200 : 12)));
    const offset = (page - 1) * limit;
    const today = getIstToday();

    let where = 'WHERE 1=1';
    const params: any[] = [];
    if (category && category !== 'all') {
      where += ' AND category = ?';
      params.push(category);
    }
    if (status === 'reserved') {
      where += ` AND id IN (
        SELECT DISTINCT ac.choli_id
        FROM appointment_cholis ac
        JOIN appointments a ON ac.appointment_id = a.id
        WHERE ac.choli_id IS NOT NULL
          AND a.status != 'cancelled'
          AND COALESCE(NULLIF(ac.return_date, ''), a.appointment_date) >= ?
      )`;
      params.push(today);
    } else if (status && status !== 'all' && VALID_CHOLI_STATUSES.has(status)) {
      where += ' AND status = ?';
      params.push(status);
    }
    if (search) {
      where += ' AND (name LIKE ? OR notes LIKE ? OR category LIKE ? OR rented_to LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const countRow = await db.prepare(`SELECT COUNT(*) as total FROM cholis ${where}`).bind(...params).first<{ total: number }>();
    const total = Number(countRow?.total ?? 0);

    const cols = compact
      ? 'id, name, category, rent_price, sale_price, status, notes, rented_to, rented_phone, return_date, created_at'
      : '*';

    const { results } = await db
      .prepare(`SELECT ${cols} FROM cholis ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .bind(...params, limit, offset)
      .all();

    const items = ((results || []) as any[]).map((r) => ({ ...r, upcoming_bookings: [] as CholiReservation[] }));
    if (items.length > 0) {
      const choliIds = items.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
      const resMap = await getCholiReservationsMap(db, choliIds, { upcomingOnly: true });
      for (const item of items) {
        item.upcoming_bookings = resMap[Number(item.id)] || [];
      }
    }

    return c.json({
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch {
    return c.json({ error: 'Failed to load cholis' }, 500);
  }
});

app.post('/api/cholis/check-conflicts', async (c) => {
  try {
    const db = c.env.DB;
    const body = await c.req.json<{
      items?: { choli_id: number; start_date: string; end_date: string }[];
      choli_id?: number;
      start_date?: string;
      end_date?: string;
      exclude_appointment_id?: number | null;
    }>();

    const checkList: { choli_id: number; start_date: string; end_date: string }[] = Array.isArray(body.items)
      ? body.items
      : body.choli_id
      ? [{ choli_id: Number(body.choli_id), start_date: String(body.start_date || ''), end_date: String(body.end_date || '') }]
      : [];

    const validChecks = checkList
      .map((it) => ({
        choli_id: Number(it.choli_id),
        start_date: String(it.start_date || ''),
        end_date: String(it.end_date || it.start_date || ''),
      }))
      .filter((it) => Number.isInteger(it.choli_id) && it.choli_id > 0 && isValidDateStr(it.start_date) && isValidDateStr(it.end_date));

    if (validChecks.length === 0) {
      return c.json({ conflicts: [] });
    }

    const excludeId = body.exclude_appointment_id ? Number(body.exclude_appointment_id) : null;
    const ids = Array.from(new Set(validChecks.map((it) => it.choli_id)));
    const resMap = await getCholiReservationsMap(db, ids, { upcomingOnly: false, excludeAppointmentId: excludeId });

    const placeholders = ids.map(() => '?').join(',');
    const { results: choliRows } = await db
      .prepare(`SELECT id, name, status, rented_to, rented_phone, return_date FROM cholis WHERE id IN (${placeholders})`)
      .bind(...ids)
      .all();
    const choliById = new Map<number, any>();
    for (const row of (choliRows || []) as any[]) {
      choliById.set(Number(row.id), row);
    }

    const today = getIstToday();
    const conflicts: {
      choli_id: number;
      choli_name: string;
      customer_name: string;
      customer_phone: string;
      start_date: string;
      end_date: string;
      source: 'bridal' | 'rental';
      appointment_id: number | null;
    }[] = [];

    for (const reqItem of validChecks) {
      const start = reqItem.start_date;
      const end = reqItem.end_date < start ? start : reqItem.end_date;
      const choliRow = choliById.get(reqItem.choli_id);
      const choliName = choliRow?.name || `Choli #${reqItem.choli_id}`;
      const reservations = resMap[reqItem.choli_id] || [];

      for (const r of reservations) {
        if (dateRangesOverlap(start, end, r.start_date, r.end_date)) {
          conflicts.push({
            choli_id: reqItem.choli_id,
            choli_name: choliName,
            customer_name: r.customer_name,
            customer_phone: r.customer_phone,
            start_date: r.start_date,
            end_date: r.end_date,
            source: 'bridal',
            appointment_id: r.appointment_id,
          });
        }
      }

      // Also check manual rental status if not already covered by an overlapping bridal reservation
      if (choliRow && choliRow.status === 'rented') {
        const rentEnd = isValidDateStr(choliRow.return_date) && choliRow.return_date >= today ? choliRow.return_date : today;
        if (dateRangesOverlap(start, end, today, rentEnd)) {
          const alreadyListed = conflicts.some(
            (cf) =>
              cf.choli_id === reqItem.choli_id &&
              cf.customer_name.trim().toLowerCase() === String(choliRow.rented_to || '').trim().toLowerCase() &&
              cf.end_date === rentEnd
          );
          if (!alreadyListed) {
            conflicts.push({
              choli_id: reqItem.choli_id,
              choli_name: choliName,
              customer_name: String(choliRow.rented_to || 'Active Renter'),
              customer_phone: String(choliRow.rented_phone || ''),
              start_date: today,
              end_date: rentEnd,
              source: 'rental',
              appointment_id: null,
            });
          }
        }
      }
    }

    return c.json({ conflicts });
  } catch (err) {
    console.error('Choli conflict check failed:', err);
    return c.json({ error: 'Failed to check choli availability' }, 500);
  }
});

app.post('/api/cholis', async (c) => {
  try {
    const db = c.env.DB;
    const body = await c.req.json<{
      name: string;
      category?: string;
      rent_price: number;
      sale_price?: number;
      photo_data?: string | null;
      status?: string;
      notes?: string;
      rented_to?: string;
      rented_phone?: string;
      return_date?: string;
    }>();

    const name = String(body.name || '').trim();
    if (!name) return c.json({ error: 'Choli name is required' }, 400);
    if (!isValidPhotoData(body.photo_data)) {
      return c.json({ error: 'Invalid photo format. Please upload a JPEG, PNG, or WebP image.' }, 400);
    }

    const rent_price = Math.max(0, Number(body.rent_price) || 0);
    const sale_price = Math.max(0, Number(body.sale_price) || 0);
    const status = body.status && VALID_CHOLI_STATUSES.has(body.status) ? body.status : 'available';
    const rented_to = status === 'rented' ? String(body.rented_to || '').trim() : '';
    const rented_phone = status === 'rented' ? String(body.rented_phone || '').trim() : '';
    const return_date = status === 'rented' && isValidDateStr(body.return_date) ? body.return_date : '';

    const res = await db
      .prepare(`
        INSERT INTO cholis (name, category, rent_price, sale_price, photo_data, status, notes, rented_to, rented_phone, return_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        name,
        body.category || 'Bridal',
        rent_price,
        sale_price,
        body.photo_data || null,
        status,
        String(body.notes || '').trim(),
        rented_to,
        rented_phone,
        return_date
      )
      .run();

    return c.json({ success: true, id: res.meta?.last_row_id }, 201);
  } catch {
    return c.json({ error: 'Failed to save choli' }, 500);
  }
});

app.patch('/api/cholis/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid choli ID' }, 400);
    const db = c.env.DB;

    const body = await c.req.json<{
      name?: string;
      category?: string;
      rent_price?: number;
      sale_price?: number;
      photo_data?: string | null;
      status?: string;
      notes?: string;
      rented_to?: string;
      rented_phone?: string;
      return_date?: string;
    }>();

    if (body.photo_data !== undefined && !isValidPhotoData(body.photo_data)) {
      return c.json({ error: 'Invalid photo format.' }, 400);
    }

    const updates: string[] = [];
    const params: any[] = [];

    if (body.name !== undefined) {
      const trimmed = String(body.name).trim();
      if (!trimmed) return c.json({ error: 'Choli name cannot be empty' }, 400);
      updates.push('name = ?');
      params.push(trimmed);
    }
    if (body.category !== undefined) {
      updates.push('category = ?');
      params.push(body.category);
    }
    if (body.rent_price !== undefined) {
      updates.push('rent_price = ?');
      params.push(Math.max(0, Number(body.rent_price) || 0));
    }
    if (body.sale_price !== undefined) {
      updates.push('sale_price = ?');
      params.push(Math.max(0, Number(body.sale_price) || 0));
    }
    if (body.photo_data !== undefined) {
      updates.push('photo_data = ?');
      params.push(body.photo_data || null);
    }
    if (body.status !== undefined) {
      if (!VALID_CHOLI_STATUSES.has(body.status)) {
        return c.json({ error: 'Invalid choli status' }, 400);
      }
      updates.push('status = ?');
      params.push(body.status);
      if (body.status === 'available') {
        updates.push("rented_to = ''", "rented_phone = ''", "return_date = ''");
      }
    }
    if (body.notes !== undefined) {
      updates.push('notes = ?');
      params.push(String(body.notes).trim());
    }
    if (body.status !== 'available') {
      if (body.rented_to !== undefined) {
        updates.push('rented_to = ?');
        params.push(String(body.rented_to).trim());
      }
      if (body.rented_phone !== undefined) {
        updates.push('rented_phone = ?');
        params.push(String(body.rented_phone).trim());
      }
      if (body.return_date !== undefined) {
        updates.push('return_date = ?');
        params.push(isValidDateStr(body.return_date) ? body.return_date : '');
      }
    }

    if (updates.length === 0) return c.json({ success: true });

    params.push(id);
    await db.prepare(`UPDATE cholis SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to update choli' }, 500);
  }
});

app.delete('/api/cholis/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid choli ID' }, 400);
    await c.env.DB.prepare('DELETE FROM cholis WHERE id = ?').bind(id).run();
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to delete choli' }, 500);
  }
});

// ─────────────────────────────────────────────
// 8. SETTINGS (HASHED PIN UPDATE)
// ─────────────────────────────────────────────
app.get('/api/settings', async (c) => {
  const db = c.env.DB;
  const parlourName = await getSetting(db, 'parlour_name', 'Vrunda Beauty Parlour');
  const parlourPhone = await getSetting(db, 'parlour_phone', '+91 9876543210');
  const currency = await getSetting(db, 'currency', '₹');
  const envManagedPin = Boolean(getAdminPin(c.env));
  return c.json({ parlourName, parlourPhone, currency, envManagedPin });
});

app.post('/api/settings', async (c) => {
  try {
    const db = c.env.DB;
    const { parlourName, parlourPhone, passcode } = await c.req.json<{
      parlourName?: string;
      parlourPhone?: string;
      passcode?: string;
    }>();

    if (parlourName && parlourName.trim()) {
      await db
        .prepare('INSERT OR REPLACE INTO settings ("key", "value") VALUES (?, ?)')
        .bind('parlour_name', parlourName.trim())
        .run();
    }
    if (parlourPhone !== undefined) {
      await db
        .prepare('INSERT OR REPLACE INTO settings ("key", "value") VALUES (?, ?)')
        .bind('parlour_phone', String(parlourPhone).trim())
        .run();
    }
    if (passcode && passcode.trim()) {
      if (getAdminPin(c.env)) {
        return c.json({ error: 'PIN is managed via server environment variable (ADMIN_PIN).' }, 400);
      }
      if (!isValidPin(passcode)) {
        return c.json({ error: 'Security PIN must be 4 to 6 digits.' }, 400);
      }
      await db
        .prepare('INSERT OR REPLACE INTO settings ("key", "value") VALUES (?, ?)')
        .bind('passcode_hash', hashPin(passcode.trim()))
        .run();
      await db.prepare('DELETE FROM settings WHERE "key" = ?').bind('passcode').run();
    }
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to update settings' }, 500);
  }
});

// ─────────────────────────────────────────────
// 9. REPORTS API (EXCLUDES CANCELLED ORDERS FROM REVENUE)
// ─────────────────────────────────────────────
app.get('/api/reports', async (c) => {
  const db = c.env.DB;
  const type = c.req.query('type') || 'weekly';
  let startDate = c.req.query('startDate');
  let endDate = c.req.query('endDate');
  const todayStr = getIstToday();

  if (type === 'weekly') {
    const [y, m, d] = todayStr.split('-').map(Number);
    const startObj = new Date(Date.UTC(y, m - 1, d - 6));
    startDate = isValidDateStr(startDate) ? startDate : startObj.toISOString().slice(0, 10);
    endDate = isValidDateStr(endDate) ? endDate : todayStr;
  } else if (type === 'monthly') {
    const rawMonth = c.req.query('month');
    const month = isValidMonthStr(rawMonth) ? rawMonth : todayStr.slice(0, 7);
    startDate = `${month}-01`;
    const [y, m] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    endDate = `${month}-${String(lastDay).padStart(2, '0')}`;
  } else if (type === 'yearly') {
    const rawYear = c.req.query('year');
    const year = rawYear && /^\d{4}$/.test(rawYear) ? rawYear : todayStr.slice(0, 4);
    startDate = `${year}-01-01`;
    endDate = `${year}-12-31`;
  } else {
    startDate = isValidDateStr(startDate) ? startDate : todayStr;
    endDate = isValidDateStr(endDate) ? endDate : todayStr;
  }

  // Exclude cancelled orders from active totals & revenue; track cancelled_count separately
  const summary = await db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN 1 ELSE 0 END), 0) as total_orders,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN total_amount ELSE 0 END), 0) as total_expected,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN COALESCE(paid_amount, 0) ELSE 0 END), 0) as total_collected,
        COALESCE(SUM(CASE WHEN status != 'cancelled' THEN MAX(0, total_amount - COALESCE(paid_amount, 0)) ELSE 0 END), 0) as total_pending,
        COALESCE(SUM(CASE WHEN status != 'cancelled' AND (payment_status = 'partial' OR (paid_amount > 0 AND paid_amount < total_amount)) THEN 1 ELSE 0 END), 0) as partial_count,
        COALESCE(SUM(CASE WHEN status != 'cancelled' AND paid_amount >= total_amount AND total_amount > 0 THEN 1 ELSE 0 END), 0) as fully_paid_count,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) as completed_count,
        COALESCE(SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END), 0) as confirmed_count,
        COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) as pending_count,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) as cancelled_count
      FROM appointments
      WHERE appointment_date >= ? AND appointment_date <= ?
    `)
    .bind(startDate, endDate)
    .first();

  const payByMethod = await db
    .prepare(`
      SELECT
        LOWER(p.payment_method) as method,
        COALESCE(SUM(p.amount), 0) as total
      FROM payments p
      JOIN appointments a ON p.appointment_id = a.id
      WHERE a.appointment_date >= ? AND a.appointment_date <= ? AND a.status != 'cancelled'
      GROUP BY LOWER(p.payment_method)
    `)
    .bind(startDate, endDate)
    .all();

  let paid_cash = 0;
  let paid_upi = 0;
  let paid_card = 0;
  for (const row of (payByMethod.results || []) as any[]) {
    if (row.method === 'cash') paid_cash += Number(row.total || 0);
    else if (row.method === 'upi') paid_upi += Number(row.total || 0);
    else if (row.method === 'card') paid_card += Number(row.total || 0);
  }

  if (paid_cash === 0 && paid_upi === 0 && paid_card === 0) {
    const legacy = await db
      .prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN payment_status = 'paid_cash' THEN paid_amount ELSE 0 END), 0) as l_cash,
          COALESCE(SUM(CASE WHEN payment_status = 'paid_upi' THEN paid_amount ELSE 0 END), 0) as l_upi,
          COALESCE(SUM(CASE WHEN payment_status = 'paid_card' THEN paid_amount ELSE 0 END), 0) as l_card
        FROM appointments
        WHERE appointment_date >= ? AND appointment_date <= ? AND status != 'cancelled'
      `)
      .bind(startDate, endDate)
      .first<any>();
    if (legacy) {
      paid_cash = Number(legacy.l_cash || 0);
      paid_upi = Number(legacy.l_upi || 0);
      paid_card = Number(legacy.l_card || 0);
    }
  }

  const { results: appointments } = await db
    .prepare(`
      SELECT
        a.id,
        a.customer_name,
        a.customer_phone,
        a.appointment_date,
        a.appointment_time,
        a.total_amount,
        COALESCE(a.paid_amount, 0) as paid_amount,
        MAX(0, a.total_amount - COALESCE(a.paid_amount, 0)) as due_amount,
        a.status,
        a.payment_status,
        a.notes,
        COALESCE(a.staff_name, '') as staff_name,
        COALESCE(GROUP_CONCAT(s.service_name, ', '), '') as services_list
      FROM appointments a
      LEFT JOIN appointment_services s ON a.id = s.appointment_id
      WHERE a.appointment_date >= ? AND a.appointment_date <= ?
      GROUP BY a.id
      ORDER BY a.appointment_date ASC, a.appointment_time ASC
    `)
    .bind(startDate, endDate)
    .all();

  const { results: expenses } = await db
    .prepare(`
      SELECT * FROM expenses
      WHERE expense_date >= ? AND expense_date <= ?
      ORDER BY expense_date ASC, id ASC
    `)
    .bind(startDate, endDate)
    .all();

  const total_expenses = (expenses || []).reduce((acc: number, e: any) => acc + Number(e.amount || 0), 0);
  const total_collected = Number((summary as any)?.total_collected || 0);
  const net_profit = total_collected - total_expenses;

  // Staff commission breakdown for this report period
  const { results: staffRows } = await db
    .prepare(`
      SELECT
        st.id,
        st.name,
        st.role,
        st.commission_rate,
        COUNT(a.id) as orders_count,
        COALESCE(SUM(a.total_amount), 0) as revenue_generated,
        COALESCE(SUM(a.paid_amount), 0) as collected_generated
      FROM staff st
      LEFT JOIN appointments a
        ON a.staff_id = st.id
        AND a.status != 'cancelled'
        AND a.appointment_date >= ? AND a.appointment_date <= ?
      WHERE st.is_active = 1
      GROUP BY st.id
      ORDER BY revenue_generated DESC, st.name ASC
    `)
    .bind(startDate, endDate)
    .all();

  const staffSummary = ((staffRows || []) as any[]).map((st) => {
    const rev = Number(st.revenue_generated || 0);
    const rate = Number(st.commission_rate || 0);
    return {
      ...st,
      orders_count: Number(st.orders_count || 0),
      revenue_generated: rev,
      collected_generated: Number(st.collected_generated || 0),
      commission_earned: Math.round((rev * rate) / 100),
    };
  });

  const parlourName = await getSetting(db, 'parlour_name', 'Vrunda Beauty Parlour');
  const parlourPhone = await getSetting(db, 'parlour_phone', '+91 9876543210');
  const currency = await getSetting(db, 'currency', '₹');

  return c.json({
    type,
    startDate,
    endDate,
    parlourName,
    parlourPhone,
    currency,
    summary: {
      ...(summary || {}),
      paid_cash,
      paid_upi,
      paid_card,
      total_expenses,
      net_profit,
    },
    appointments: appointments || [],
    expenses: expenses || [],
    staffSummary,
  });
});

// ─────────────────────────────────────────────
// 10. TIME SLOT CONFLICT CHECKER
// ─────────────────────────────────────────────
app.get('/api/appointments/conflicts', async (c) => {
  try {
    const db = c.env.DB;
    const date = c.req.query('date') || '';
    const time = c.req.query('time') || '';
    const excludeId = Number(c.req.query('excludeId')) || 0;

    if (!isValidDateStr(date) || !isValidTimeStr(time)) {
      return c.json({ conflicts: [] });
    }

    const targetMins = timeToMinutes(time);
    const conflicts: {
      id: number;
      customer_name: string;
      time: string;
      title: string;
      staff_name: string;
    }[] = [];

    const { results: appts } = await db
      .prepare(`
        SELECT id, customer_name, appointment_time, COALESCE(staff_name, '') as staff_name, is_bridal
        FROM appointments
        WHERE appointment_date = ? AND status != 'cancelled' AND id != ?
      `)
      .bind(date, excludeId)
      .all();

    const seenApptIds = new Set<number>();
    for (const a of (appts || []) as any[]) {
      if (Math.abs(timeToMinutes(a.appointment_time) - targetMins) < 45) {
        seenApptIds.add(a.id);
        conflicts.push({
          id: a.id,
          customer_name: a.customer_name,
          time: a.appointment_time,
          title: a.is_bridal ? 'Bridal Booking' : 'Appointment',
          staff_name: a.staff_name || '',
        });
      }
    }

    const { results: sessions } = await db
      .prepare(`
        SELECT s.appointment_id, s.session_title, s.session_time, a.customer_name, COALESCE(a.staff_name, '') as staff_name
        FROM appointment_sessions s
        JOIN appointments a ON s.appointment_id = a.id
        WHERE s.session_date = ? AND a.status != 'cancelled' AND a.id != ?
      `)
      .bind(date, excludeId)
      .all();

    for (const s of (sessions || []) as any[]) {
      if (seenApptIds.has(s.appointment_id)) continue;
      if (Math.abs(timeToMinutes(s.session_time) - targetMins) < 45) {
        conflicts.push({
          id: s.appointment_id,
          customer_name: s.customer_name,
          time: s.session_time,
          title: s.session_title || 'Bridal Session',
          staff_name: s.staff_name || '',
        });
      }
    }

    return c.json({ conflicts });
  } catch {
    return c.json({ conflicts: [] });
  }
});

// ─────────────────────────────────────────────
// 11. FOLLOW-UP REMINDERS (TOMORROW / OVERDUE CHOLIS / DUES)
// ─────────────────────────────────────────────
app.get('/api/reminders', async (c) => {
  try {
    const db = c.env.DB;
    const requestedToday = c.req.query('today');
    const today = isValidDateStr(requestedToday) ? requestedToday : getIstToday();
    const tomorrow = addDaysToDateStr(today, 1);

    // 1. Tomorrow's appointments & bridal sessions
    const { results: tomorrowAppts } = await db
      .prepare(`
        SELECT
          a.id,
          a.customer_name,
          a.customer_phone,
          a.appointment_date,
          a.appointment_time,
          a.total_amount,
          COALESCE(a.paid_amount, 0) as paid_amount,
          MAX(0, a.total_amount - COALESCE(a.paid_amount, 0)) as due_amount,
          COALESCE(a.is_bridal, 0) as is_bridal,
          COALESCE(GROUP_CONCAT(s.service_name, ', '), '') as services_list
        FROM appointments a
        LEFT JOIN appointment_services s ON a.id = s.appointment_id
        WHERE a.status != 'cancelled' AND a.status != 'completed'
          AND (a.appointment_date = ? OR a.id IN (SELECT appointment_id FROM appointment_sessions WHERE session_date = ?))
        GROUP BY a.id
        ORDER BY a.appointment_time ASC
      `)
      .bind(tomorrow, tomorrow)
      .all();

    const tomorrowList = await hydrateAppointments(db, (tomorrowAppts || []) as any[]);

    // 2. Overdue or due-today rented cholis
    const { results: dueCholis } = await db
      .prepare(`
        SELECT id, name, category, rent_price, rented_to, rented_phone, return_date
        FROM cholis
        WHERE status = 'rented' AND return_date != '' AND return_date <= ?
        ORDER BY return_date ASC
      `)
      .bind(today)
      .all();

    // 3. Pending balances on active orders (prioritize past/today orders first, then upcoming)
    const { results: pendingBalances } = await db
      .prepare(`
        SELECT
          id,
          customer_name,
          customer_phone,
          appointment_date,
          appointment_time,
          total_amount,
          COALESCE(paid_amount, 0) as paid_amount,
          MAX(0, total_amount - COALESCE(paid_amount, 0)) as due_amount,
          status
        FROM appointments
        WHERE status != 'cancelled' AND (total_amount - COALESCE(paid_amount, 0)) > 0
        ORDER BY CASE WHEN appointment_date <= ? THEN 0 ELSE 1 END, appointment_date ASC
        LIMIT 15
      `)
      .bind(today)
      .all();

    return c.json({
      today,
      tomorrow,
      tomorrowAppointments: tomorrowList,
      dueCholis: dueCholis || [],
      pendingBalances: pendingBalances || [],
    });
  } catch (err) {
    console.error('Failed to load reminders:', err);
    return c.json({ tomorrowAppointments: [], dueCholis: [], pendingBalances: [] });
  }
});

// ─────────────────────────────────────────────
// 12. EXPENSES CRUD
// ─────────────────────────────────────────────
app.get('/api/expenses', async (c) => {
  try {
    const db = c.env.DB;
    const rawMonth = c.req.query('month');
    const category = c.req.query('category') || 'all';
    const month = isValidMonthStr(rawMonth) ? rawMonth : getIstToday().slice(0, 7);

    let where = 'WHERE substr(expense_date, 1, 7) = ?';
    const params: any[] = [month];
    if (category && category !== 'all') {
      where += ' AND category = ?';
      params.push(category);
    }

    const { results } = await db
      .prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`)
      .bind(...params)
      .all();

    const items = (results || []) as any[];
    let total = 0;
    const byCategory: Record<string, number> = {};
    for (const e of items) {
      const amt = Number(e.amount || 0);
      total += amt;
      byCategory[e.category] = (byCategory[e.category] || 0) + amt;
    }

    return c.json({ month, total, byCategory, items });
  } catch {
    return c.json({ error: 'Failed to load expenses' }, 500);
  }
});

app.post('/api/expenses', async (c) => {
  try {
    const db = c.env.DB;
    const body = await c.req.json<{
      title?: string;
      category?: string;
      amount?: number;
      expense_date?: string;
      payment_method?: string;
      notes?: string;
    }>();

    const title = String(body.title || '').trim();
    const amount = Number(body.amount);
    const expense_date = isValidDateStr(body.expense_date) ? body.expense_date : getIstToday();
    const category = body.category && VALID_EXPENSE_CATEGORIES.has(body.category) ? body.category : 'Other';
    const rawMethod = String(body.payment_method || 'cash').toLowerCase();
    const payment_method = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'cash';
    const notes = String(body.notes || '').trim();

    if (!title || !Number.isFinite(amount) || amount <= 0) {
      return c.json({ error: 'Please provide an expense title and positive amount.' }, 400);
    }

    const res = await db
      .prepare(`
        INSERT INTO expenses (title, category, amount, expense_date, payment_method, notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .bind(title, category, amount, expense_date, payment_method, notes)
      .run();

    return c.json({ success: true, id: res.meta?.last_row_id }, 201);
  } catch {
    return c.json({ error: 'Failed to save expense' }, 500);
  }
});

app.patch('/api/expenses/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid expense ID' }, 400);
    const db = c.env.DB;
    const body = await c.req.json<{
      title?: string;
      category?: string;
      amount?: number;
      expense_date?: string;
      payment_method?: string;
      notes?: string;
    }>();

    const title = String(body.title || '').trim();
    const amount = Number(body.amount);
    if (!title || !Number.isFinite(amount) || amount <= 0) {
      return c.json({ error: 'Valid title and positive amount are required.' }, 400);
    }
    const expense_date = isValidDateStr(body.expense_date) ? body.expense_date : getIstToday();
    const category = body.category && VALID_EXPENSE_CATEGORIES.has(body.category) ? body.category : 'Other';
    const rawMethod = String(body.payment_method || 'cash').toLowerCase();
    const payment_method = VALID_PAYMENT_METHODS.has(rawMethod) ? rawMethod : 'cash';
    const notes = String(body.notes || '').trim();

    await db
      .prepare(`
        UPDATE expenses SET title = ?, category = ?, amount = ?, expense_date = ?, payment_method = ?, notes = ?
        WHERE id = ?
      `)
      .bind(title, category, amount, expense_date, payment_method, notes, id)
      .run();

    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to update expense' }, 500);
  }
});

app.delete('/api/expenses/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid expense ID' }, 400);
    await c.env.DB.prepare('DELETE FROM expenses WHERE id = ?').bind(id).run();
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to delete expense' }, 500);
  }
});

// ─────────────────────────────────────────────
// 13. STAFF & COMMISSION TRACKING CRUD
// ─────────────────────────────────────────────
app.get('/api/staff', async (c) => {
  try {
    const db = c.env.DB;
    const rawMonth = c.req.query('month');
    const month = isValidMonthStr(rawMonth) ? rawMonth : getIstToday().slice(0, 7);

    const { results } = await db
      .prepare(`
        SELECT
          st.*,
          COUNT(a.id) as orders_count,
          COALESCE(SUM(a.total_amount), 0) as revenue_generated,
          COALESCE(SUM(a.paid_amount), 0) as collected_generated
        FROM staff st
        LEFT JOIN appointments a
          ON a.staff_id = st.id
          AND a.status != 'cancelled'
          AND substr(a.appointment_date, 1, 7) = ?
        WHERE st.is_active = 1
        GROUP BY st.id
        ORDER BY st.name ASC
      `)
      .bind(month)
      .all();

    const items = ((results || []) as any[]).map((st) => {
      const rev = Number(st.revenue_generated || 0);
      const rate = Number(st.commission_rate || 0);
      const base = Number(st.base_salary || 0);
      const commission = Math.round((rev * rate) / 100);
      return {
        ...st,
        orders_count: Number(st.orders_count || 0),
        revenue_generated: rev,
        collected_generated: Number(st.collected_generated || 0),
        commission_earned: commission,
        total_payout: base + commission,
      };
    });

    return c.json({ month, items });
  } catch {
    return c.json({ error: 'Failed to load staff' }, 500);
  }
});

app.post('/api/staff', async (c) => {
  try {
    const db = c.env.DB;
    const body = await c.req.json<{
      name?: string;
      phone?: string;
      role?: string;
      commission_rate?: number;
      base_salary?: number;
    }>();

    const name = String(body.name || '').trim();
    const phone = String(body.phone || '').trim();
    const role = String(body.role || 'Beautician').trim() || 'Beautician';
    const commission_rate = Math.min(100, Math.max(0, Number(body.commission_rate) || 0));
    const base_salary = Math.max(0, Number(body.base_salary) || 0);

    if (!name) return c.json({ error: 'Staff member name is required.' }, 400);

    const res = await db
      .prepare('INSERT INTO staff (name, phone, role, commission_rate, base_salary) VALUES (?, ?, ?, ?, ?)')
      .bind(name, phone, role, commission_rate, base_salary)
      .run();

    return c.json({ success: true, id: res.meta?.last_row_id }, 201);
  } catch {
    return c.json({ error: 'Failed to add staff member' }, 500);
  }
});

app.patch('/api/staff/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid staff ID' }, 400);
    const db = c.env.DB;
    const body = await c.req.json<{
      name?: string;
      phone?: string;
      role?: string;
      commission_rate?: number;
      base_salary?: number;
    }>();

    const name = String(body.name || '').trim();
    if (!name) return c.json({ error: 'Staff name is required.' }, 400);
    const phone = String(body.phone || '').trim();
    const role = String(body.role || 'Beautician').trim() || 'Beautician';
    const commission_rate = Math.min(100, Math.max(0, Number(body.commission_rate) || 0));
    const base_salary = Math.max(0, Number(body.base_salary) || 0);

    await db
      .prepare('UPDATE staff SET name = ?, phone = ?, role = ?, commission_rate = ?, base_salary = ? WHERE id = ?')
      .bind(name, phone, role, commission_rate, base_salary, id)
      .run();

    // Keep denormalized staff_name in sync on appointments
    await db.prepare('UPDATE appointments SET staff_name = ? WHERE staff_id = ?').bind(name, id).run();

    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to update staff member' }, 500);
  }
});

app.delete('/api/staff/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'Invalid staff ID' }, 400);
    await c.env.DB.prepare('UPDATE staff SET is_active = 0 WHERE id = ?').bind(id).run();
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'Failed to remove staff member' }, 500);
  }
});

// ─────────────────────────────────────────────
// 14. SAFE JSON BACKUP & RESTORE (EXCLUDES AUTH SECRETS)
// ─────────────────────────────────────────────
const SAFE_SETTING_KEYS = new Set(['parlour_name', 'parlour_phone', 'currency']);

app.get('/api/backup', async (c) => {
  try {
    const db = c.env.DB;
    const [
      settingsRes,
      servicesRes,
      staffRes,
      apptsRes,
      apptSrvRes,
      paymentsRes,
      sessionsRes,
      apptCholisRes,
      cholisRes,
      expensesRes,
    ] = await Promise.all([
      db.prepare('SELECT "key", "value" FROM settings').all(),
      db.prepare('SELECT * FROM services ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM staff ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM appointments ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM appointment_services ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM payments ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM appointment_sessions ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM appointment_cholis ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM cholis ORDER BY id ASC').all(),
      db.prepare('SELECT * FROM expenses ORDER BY id ASC').all(),
    ]);

    // Never export passcode or passcode_hash in backups
    const safeSettings = ((settingsRes.results || []) as any[]).filter((s) => SAFE_SETTING_KEYS.has(s.key));

    return c.json({
      version: 2,
      exportedAt: getIstTimestamp(),
      data: {
        settings: safeSettings,
        services: servicesRes.results || [],
        staff: staffRes.results || [],
        appointments: apptsRes.results || [],
        appointment_services: apptSrvRes.results || [],
        payments: paymentsRes.results || [],
        appointment_sessions: sessionsRes.results || [],
        appointment_cholis: apptCholisRes.results || [],
        cholis: cholisRes.results || [],
        expenses: expensesRes.results || [],
      },
    });
  } catch (err) {
    console.error('Backup export failed:', err);
    return c.json({ error: 'Failed to generate backup' }, 500);
  }
});

app.post('/api/restore', async (c) => {
  try {
    const db = c.env.DB;
    const rawText = await c.req.text();
    if (!rawText || rawText.length > 15_000_000) {
      return c.json({ error: 'Backup file is empty or exceeds the 15MB limit.' }, 400);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return c.json({ error: 'Invalid JSON backup file.' }, 400);
    }

    const payload = parsed?.data;
    if (!payload || typeof payload !== 'object') {
      return c.json({ error: 'Backup file is missing the required data object.' }, 400);
    }

    const asArray = (v: unknown) => (Array.isArray(v) ? v : []);
    const settings = asArray(payload.settings);
    const services = asArray(payload.services);
    const staff = asArray(payload.staff);
    const appointments = asArray(payload.appointments);
    const appointmentServices = asArray(payload.appointment_services);
    const payments = asArray(payload.payments);
    const appointmentSessions = asArray(payload.appointment_sessions);
    const appointmentCholis = asArray(payload.appointment_cholis);
    const cholis = asArray(payload.cholis);
    const expenses = asArray(payload.expenses);

    // Pre-validate photos in cholis before mutating DB
    for (const ch of cholis) {
      if (ch && ch.photo_data && !isValidPhotoData(ch.photo_data)) {
        return c.json({ error: 'Backup contains an invalid image format in cholis.' }, 400);
      }
    }

    // Clear existing business tables (preserving auth credentials in settings!)
    await db.prepare('DELETE FROM payments').run();
    await db.prepare('DELETE FROM appointment_services').run();
    await db.prepare('DELETE FROM appointment_sessions').run();
    await db.prepare('DELETE FROM appointment_cholis').run();
    await db.prepare('DELETE FROM appointments').run();
    await db.prepare('DELETE FROM services').run();
    await db.prepare('DELETE FROM staff').run();
    await db.prepare('DELETE FROM cholis').run();
    await db.prepare('DELETE FROM expenses').run();

    // Restore safe display settings only
    for (const s of settings) {
      if (s && SAFE_SETTING_KEYS.has(s.key) && typeof s.value === 'string') {
        await db
          .prepare('INSERT OR REPLACE INTO settings ("key", "value") VALUES (?, ?)')
          .bind(s.key, s.value.trim())
          .run();
      }
    }

    for (const s of services) {
      if (!s || !s.name) continue;
      await db
        .prepare(
          'INSERT INTO services (id, name, category, price, duration_minutes, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(
          Number.isInteger(Number(s.id)) ? Number(s.id) : null,
          String(s.name).trim(),
          String(s.category || 'General').trim(),
          Math.max(0, Number(s.price) || 0),
          Math.max(5, Number(s.duration_minutes) || 30),
          s.is_active === 0 ? 0 : 1,
          String(s.created_at || getIstTimestamp())
        )
        .run();
    }

    for (const st of staff) {
      if (!st || !st.name) continue;
      await db
        .prepare(
          'INSERT INTO staff (id, name, phone, role, commission_rate, base_salary, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(
          Number.isInteger(Number(st.id)) ? Number(st.id) : null,
          String(st.name).trim(),
          String(st.phone || '').trim(),
          String(st.role || 'Beautician').trim(),
          Math.min(100, Math.max(0, Number(st.commission_rate) || 0)),
          Math.max(0, Number(st.base_salary) || 0),
          st.is_active === 0 ? 0 : 1,
          String(st.created_at || getIstTimestamp())
        )
        .run();
    }

    const validApptIds = new Set<number>();
    for (const a of appointments) {
      if (!a || !a.customer_name || !isValidDateStr(a.appointment_date)) continue;
      const status = VALID_APPT_STATUSES.has(a.status) ? a.status : 'confirmed';
      const idVal = Number.isInteger(Number(a.id)) ? Number(a.id) : null;
      const res = await db
        .prepare(`
          INSERT INTO appointments (id, customer_name, customer_phone, appointment_date, appointment_time, total_amount, paid_amount, status, payment_status, notes, is_bridal, staff_id, staff_name, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(
          idVal,
          String(a.customer_name).trim(),
          String(a.customer_phone || '').trim(),
          a.appointment_date,
          String(a.appointment_time || '11:00'),
          Math.max(0, Number(a.total_amount) || 0),
          Math.max(0, Number(a.paid_amount) || 0),
          status,
          String(a.payment_status || 'pending'),
          String(a.notes || ''),
          a.is_bridal ? 1 : 0,
          a.staff_id ? Number(a.staff_id) : null,
          String(a.staff_name || ''),
          String(a.created_at || getIstTimestamp()),
          String(a.updated_at || getIstTimestamp())
        )
        .run();
      const insertedId = idVal ?? res.meta?.last_row_id;
      if (insertedId) validApptIds.add(insertedId);
    }

    for (const as of appointmentServices) {
      const apptId = Number(as?.appointment_id);
      if (!as || !validApptIds.has(apptId) || !as.service_name) continue;
      await db
        .prepare('INSERT INTO appointment_services (appointment_id, service_id, service_name, price) VALUES (?, ?, ?, ?)')
        .bind(apptId, as.service_id ? Number(as.service_id) : null, String(as.service_name).trim(), Math.max(0, Number(as.price) || 0))
        .run();
    }

    for (const p of payments) {
      const apptId = Number(p?.appointment_id);
      const amt = Number(p?.amount);
      if (!p || !validApptIds.has(apptId) || !Number.isFinite(amt) || amt <= 0) continue;
      const m = VALID_PAYMENT_METHODS.has(String(p.payment_method || '').toLowerCase())
        ? String(p.payment_method).toLowerCase()
        : 'cash';
      await db
        .prepare('INSERT INTO payments (appointment_id, amount, payment_method, payment_date, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(apptId, amt, m, String(p.payment_date || getIstTimestamp()), String(p.note || ''), String(p.created_at || getIstTimestamp()))
        .run();
    }

    for (const sess of appointmentSessions) {
      const apptId = Number(sess?.appointment_id);
      if (!sess || !validApptIds.has(apptId) || !isValidDateStr(sess.session_date)) continue;
      await db
        .prepare('INSERT INTO appointment_sessions (appointment_id, session_title, session_date, session_time, services_list, status) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(
          apptId,
          String(sess.session_title || 'Session').trim(),
          sess.session_date,
          String(sess.session_time || '10:00'),
          String(sess.services_list || ''),
          String(sess.status || 'confirmed')
        )
        .run();
    }

    for (const ch of cholis) {
      if (!ch || !ch.name) continue;
      const st = VALID_CHOLI_STATUSES.has(ch.status) ? ch.status : 'available';
      const chId = Number.isInteger(Number(ch.id)) ? Number(ch.id) : null;
      await db
        .prepare(
          'INSERT INTO cholis (id, name, category, rent_price, sale_price, photo_data, status, notes, rented_to, rented_phone, return_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(
          chId,
          String(ch.name).trim(),
          String(ch.category || 'Bridal').trim(),
          Math.max(0, Number(ch.rent_price) || 0),
          Math.max(0, Number(ch.sale_price) || 0),
          ch.photo_data || null,
          st,
          String(ch.notes || ''),
          String(ch.rented_to || ''),
          String(ch.rented_phone || ''),
          isValidDateStr(ch.return_date) ? ch.return_date : '',
          String(ch.created_at || getIstTimestamp())
        )
        .run();
    }

    for (const ac of appointmentCholis) {
      const apptId = Number(ac?.appointment_id);
      if (!ac || !validApptIds.has(apptId) || !ac.choli_name) continue;
      await db
        .prepare(
          'INSERT INTO appointment_cholis (appointment_id, choli_id, choli_name, rent_price, deposit_amount, return_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .bind(
          apptId,
          ac.choli_id ? Number(ac.choli_id) : null,
          String(ac.choli_name).trim(),
          Math.max(0, Number(ac.rent_price) || 0),
          Math.max(0, Number(ac.deposit_amount) || 0),
          isValidDateStr(ac.return_date) ? ac.return_date : '',
          String(ac.created_at || getIstTimestamp())
        )
        .run();
    }

    for (const ex of expenses) {
      if (!ex || !ex.title || !isValidDateStr(ex.expense_date)) continue;
      const cat = VALID_EXPENSE_CATEGORIES.has(ex.category) ? ex.category : 'Other';
      const m = VALID_PAYMENT_METHODS.has(String(ex.payment_method || '').toLowerCase())
        ? String(ex.payment_method).toLowerCase()
        : 'cash';
      await db
        .prepare('INSERT INTO expenses (title, category, amount, expense_date, payment_method, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(
          String(ex.title).trim(),
          cat,
          Math.max(0, Number(ex.amount) || 0),
          ex.expense_date,
          m,
          String(ex.notes || ''),
          String(ex.created_at || getIstTimestamp())
        )
        .run();
    }

    return c.json({
      success: true,
      restored: {
        services: services.length,
        staff: staff.length,
        appointments: validApptIds.size,
        cholis: cholis.length,
        expenses: expenses.length,
      },
    });
  } catch (err) {
    console.error('Restore failed:', err);
    return c.json({ error: 'Failed to restore backup file.' }, 500);
  }
});

export default app;
