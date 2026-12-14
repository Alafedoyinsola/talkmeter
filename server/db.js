// SQLite storage via Node's built-in node:sqlite. Amounts are stored as TEXT (shannons).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tutors (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      headline TEXT NOT NULL DEFAULT '',
      rate_shannons_per_min TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      tutor_id TEXT NOT NULL REFERENCES tutors(id),
      student_name TEXT NOT NULL,
      rate_shannons_per_min TEXT NOT NULL,
      tick_seconds INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      end_reason TEXT,
      active_seconds INTEGER NOT NULL DEFAULT 0,
      paid_shannons TEXT NOT NULL DEFAULT '0',
      payment_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES sessions(id),
      payment_hash TEXT NOT NULL,
      amount_shannons TEXT NOT NULL,
      fee_shannons TEXT NOT NULL DEFAULT '0',
      status TEXT NOT NULL,
      error TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_tutor ON sessions(tutor_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_payments_session ON payments(session_id, id);
  `);

  const q = (sql) => db.prepare(sql);
  const st = {
    insertTutor: q(`INSERT INTO tutors (id, key, name, headline, rate_shannons_per_min, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)`),
    tutorById: q(`SELECT * FROM tutors WHERE id = ?`),
    tutorByKey: q(`SELECT * FROM tutors WHERE key = ?`),
    listTutors: q(`SELECT * FROM tutors ORDER BY created_at DESC LIMIT 50`),
    insertSession: q(`INSERT INTO sessions (id, tutor_id, student_name, rate_shannons_per_min, tick_seconds, status, created_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    updateSession: q(`UPDATE sessions SET status = ?, started_at = ?, ended_at = ?, end_reason = ?,
                      active_seconds = ?, paid_shannons = ?, payment_count = ? WHERE id = ?`),
    sessionById: q(`SELECT * FROM sessions WHERE id = ?`),
    sessionsForTutor: q(`SELECT * FROM sessions WHERE tutor_id = ? ORDER BY created_at DESC LIMIT 50`),
    insertPayment: q(`INSERT INTO payments (session_id, payment_hash, amount_shannons, fee_shannons, status, error, created_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    paymentsForSession: q(`SELECT * FROM payments WHERE session_id = ? ORDER BY id`),
    closeOrphans: q(`UPDATE sessions SET status = 'ended', end_reason = 'server_restart', ended_at = ?
                     WHERE status != 'ended'`),
  };

  return {
    createTutor(t) {
      st.insertTutor.run(t.id, t.key, t.name, t.headline, t.rate_shannons_per_min, t.created_at);
      return t;
    },
    tutorById: (id) => st.tutorById.get(id),
    tutorByKey: (key) => st.tutorByKey.get(key),
    listTutors: () => st.listTutors.all(),
    createSession(s) {
      st.insertSession.run(s.id, s.tutorId, s.studentName, s.rateShannons.toString(), s.tickSeconds, s.status, s.createdAt);
    },
    saveSession(s) {
      st.updateSession.run(
        s.status, s.startedAt, s.endedAt, s.endReason,
        Math.floor(s.activeMs / 1000), s.paid.toString(), s.paymentCount, s.id,
      );
    },
    sessionById: (id) => st.sessionById.get(id),
    sessionsForTutor: (tutorId) => st.sessionsForTutor.all(tutorId),
    insertPayment(p) {
      st.insertPayment.run(p.sessionId, p.hash, p.amount.toString(), p.fee.toString(), p.status, p.error, p.createdAt);
    },
    paymentsForSession: (id) => st.paymentsForSession.all(id),
    closeOrphanSessions: () => st.closeOrphans.run(Date.now()),
  };
}
