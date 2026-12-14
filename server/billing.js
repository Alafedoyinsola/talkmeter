// The billing engine.
//
// Model: "pay in advance, one slice at a time".
//  - A session is ACTIVE only while both browsers are sending heartbeats.
//  - Active time accumulates second by second (activeMs).
//  - Whenever active time reaches the time already paid for (coveredSeconds),
//    the student pays for the next slice (TICK_SECONDS) over Fiber.
//  - Pauses never double-charge: a resumed call keeps using already-paid time first.
//  So the tutor never works unpaid, and the student's worst case is one unused slice.
import { randomBytes } from 'node:crypto';

const newId = () => randomBytes(6).toString('base64url');
const newToken = () => randomBytes(18).toString('base64url');

export class SessionManager {
  constructor({ db, rail, config }) {
    this.db = db;
    this.rail = rail;
    this.cfg = config;
    this.live = new Map(); // sessionId -> session
    this.tutorSubs = new Map(); // tutorId -> Set<sse sender>
    this.loop = setInterval(() => this.step(), 1000);
    this.loop.unref?.();
  }

  // ---------- lifecycle ----------

  create(tutor, studentName) {
    const now = Date.now();
    const s = {
      id: newId(),
      tutorId: tutor.id,
      tutorName: tutor.name,
      studentName,
      rateShannons: BigInt(tutor.rate_shannons_per_min),
      tickSeconds: this.cfg.tickSeconds,
      studentToken: newToken(),
      status: 'waiting', // waiting | active | paused | ended
      pauseReason: null, // peer_away | low_balance | payment_failed
      createdAt: now,
      startedAt: null,
      endedAt: null,
      endReason: null,
      activeMs: 0,
      coveredSeconds: 0,
      paid: 0n,
      fees: 0n,
      paymentCount: 0,
      failures: 0,
      lastError: null,
      inflight: false,
      balance: null,
      recentPayments: [],
      lastStepAt: now,
      awaySince: null,
      presence: { student: now, tutor: 0 },
      subs: new Set(),
    };
    this.db.createSession(s);
    this.live.set(s.id, s);
    // show the student's balance right away, before the first payment
    this.rail.balances().then((b) => { if (s.balance === null) s.balance = b.student; }).catch(() => {});
    this.notifyTutor(s.tutorId, 'incoming_call', { sessionId: s.id, studentName });
    return s;
  }

  get(id) {
    return this.live.get(id);
  }

  heartbeat(s, role) {
    s.presence[role] = Date.now();
  }

  end(s, reason) {
    if (s.status === 'ended') return;
    s.status = 'ended';
    s.pauseReason = null;
    s.endedAt = Date.now();
    s.endReason = reason;
    this.db.saveSession(s);
    this.broadcast(s);
    this.notifyTutor(s.tutorId, 'session_update', { sessionId: s.id });
    // keep it in memory a while so late page loads still see live state
    setTimeout(() => this.live.delete(s.id), 10 * 60 * 1000).unref?.();
  }

  resume(s) {
    if (s.status !== 'paused' || s.pauseReason === 'peer_away') return;
    s.failures = 0;
    s.lastError = null;
    s.status = this.bothPresent(s) ? 'active' : 'paused';
    s.pauseReason = s.status === 'paused' ? 'peer_away' : null;
    this.broadcast(s);
  }

  // ---------- the 1-second loop ----------

  present(s, role) {
    return Date.now() - s.presence[role] < this.cfg.heartbeatTimeoutMs;
  }
  bothPresent(s) {
    return this.present(s, 'student') && this.present(s, 'tutor');
  }

  step() {
    for (const s of this.live.values()) {
      try {
        this.stepSession(s);
      } catch (e) {
        console.error(`[billing] session ${s.id}:`, e);
      }
    }
  }

  stepSession(s) {
    const now = Date.now();
    const dt = now - s.lastStepAt;
    s.lastStepAt = now;
    if (s.status === 'ended') return;

    const both = this.bothPresent(s);

    // presence transitions
    if (s.status === 'active') {
      if (both) s.activeMs += dt;
      else {
        s.status = 'paused';
        s.pauseReason = 'peer_away';
      }
    } else if (both && (s.status === 'waiting' || s.pauseReason === 'peer_away')) {
      if (!s.startedAt) s.startedAt = now;
      s.status = 'active';
      s.pauseReason = null;
    }

    // termination rules: end only after someone has been away for a whole grace period
    if (s.status === 'waiting' && now - s.createdAt > this.cfg.noShowMs) return this.end(s, 'no_show');
    const someoneAway = s.status === 'waiting' ? !this.present(s, 'student') : !both;
    if (someoneAway) s.awaySince ??= now;
    else s.awaySince = null;
    if (s.awaySince && now - s.awaySince > this.cfg.abandonMs) {
      return this.end(s, s.status === 'waiting' ? 'student_left' : 'disconnected');
    }

    // billing: pay for the next slice once paid-for time is used up
    if (s.status === 'active' && !s.inflight && s.activeMs >= s.coveredSeconds * 1000) {
      this.charge(s);
    }

    this.broadcast(s);
  }

  tickAmount(s) {
    return (s.rateShannons * BigInt(s.tickSeconds)) / 60n;
  }

  async charge(s) {
    s.inflight = true;
    const amount = this.tickAmount(s);
    let result = null;
    try {
      const { student } = await this.rail.balances();
      s.balance = student;
      if (student < amount) {
        if (s.status === 'active') {
          s.status = 'paused';
          s.pauseReason = 'low_balance';
        }
        return;
      }
      result = await this.rail.pay(amount, `talkmeter session ${s.id}`);
    } catch (e) {
      result = { hash: '', status: 'Failed', fee: 0n, error: e.message };
    } finally {
      if (result) this.recordPayment(s, amount, result);
      s.inflight = false;
      this.db.saveSession(s);
      this.broadcast(s);
    }
  }

  recordPayment(s, amount, r) {
    const createdAt = Date.now();
    this.db.insertPayment({ sessionId: s.id, hash: r.hash, amount, fee: r.fee, status: r.status, error: r.error, createdAt });
    s.recentPayments.unshift({ hash: r.hash, amount: amount.toString(), status: r.status, at: createdAt });
    s.recentPayments.length = Math.min(s.recentPayments.length, 12);

    if (r.status === 'Success') {
      s.paid += amount;
      s.fees += r.fee;
      s.paymentCount += 1;
      s.coveredSeconds += s.tickSeconds;
      s.failures = 0;
      s.lastError = null;
      if (s.balance !== null) s.balance -= amount + r.fee;
      this.notifyTutor(s.tutorId, 'payment', { sessionId: s.id, amount: amount.toString() });
      return;
    }
    s.failures += 1;
    s.lastError = r.error;
    console.warn(`[billing] session ${s.id} payment ${r.status}: ${r.error}`);
    // a payment still in flight may yet succeed: never retry it automatically (no double-pay)
    if ((r.status === 'Pending' || s.failures >= 2) && s.status === 'active') {
      s.status = 'paused';
      s.pauseReason = 'payment_failed';
    }
  }

  // ---------- views & pub/sub ----------

  view(s) {
    return {
      id: s.id,
      tutorId: s.tutorId,
      tutorName: s.tutorName,
      studentName: s.studentName,
      mode: this.rail.mode,
      status: s.status,
      pauseReason: s.pauseReason,
      rateShannonsPerMin: s.rateShannons.toString(),
      tickSeconds: s.tickSeconds,
      tickAmount: this.tickAmount(s).toString(),
      activeSeconds: Math.floor(s.activeMs / 1000),
      coveredSeconds: s.coveredSeconds,
      paid: s.paid.toString(),
      fees: s.fees.toString(),
      paymentCount: s.paymentCount,
      balance: s.balance === null ? null : s.balance.toString(),
      presence: { student: this.present(s, 'student'), tutor: this.present(s, 'tutor') },
      createdAt: s.createdAt,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      endReason: s.endReason,
      lastError: s.lastError,
      recentPayments: s.recentPayments,
    };
  }

  // view of a finished session that is no longer in memory
  viewFromDb(row, tutorName) {
    return {
      id: row.id,
      tutorId: row.tutor_id,
      tutorName,
      studentName: row.student_name,
      mode: this.rail.mode,
      status: row.status,
      pauseReason: null,
      rateShannonsPerMin: row.rate_shannons_per_min,
      tickSeconds: row.tick_seconds,
      tickAmount: ((BigInt(row.rate_shannons_per_min) * BigInt(row.tick_seconds)) / 60n).toString(),
      activeSeconds: row.active_seconds,
      coveredSeconds: row.payment_count * row.tick_seconds,
      paid: row.paid_shannons,
      fees: '0',
      paymentCount: row.payment_count,
      balance: null,
      presence: { student: false, tutor: false },
      createdAt: row.created_at,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      endReason: row.end_reason,
      lastError: null,
      recentPayments: [],
    };
  }

  subscribe(s, role, send) {
    const sub = { role, send };
    s.subs.add(sub);
    send('state', this.view(s));
    return () => {
      s.subs.delete(sub);
      // tab closed: stop billing now instead of waiting for the heartbeat timeout.
      // Not if that browser is polling instead (proxies may report a dropped stream late).
      const pollingNow = Date.now() - (s.lastPoll?.[role] ?? 0) < 3000;
      if (!pollingNow && ![...s.subs].some((x) => x.role === role)) s.presence[role] = 0;
    };
  }

  broadcast(s) {
    const v = this.view(s);
    for (const sub of s.subs) sub.send('state', v);
  }

  relaySignal(s, fromRole, data) {
    for (const sub of s.subs) if (sub.role !== fromRole) sub.send('signal', data);
    // also queue it for clients that poll (proxies such as Cloudflare quick tunnels can buffer event streams)
    const to = fromRole === 'student' ? 'tutor' : 'student';
    s.signalSeq = (s.signalSeq ?? 0) + 1;
    s.signalQueue ??= { student: [], tutor: [] };
    const q = s.signalQueue[to];
    q.push({ seq: s.signalSeq, data });
    if (q.length > 200) q.splice(0, q.length - 200);
  }

  // polling alternative to the event stream: state + signals newer than `since` (-1 = just the cursor)
  poll(s, role, since) {
    s.lastPoll ??= {};
    s.lastPoll[role] = Date.now();
    const lastSeq = s.signalSeq ?? 0;
    const signals = since < 0 ? [] : (s.signalQueue?.[role] ?? []).filter((x) => x.seq > since).map((x) => x.data);
    return { state: this.view(s), signals, lastSeq };
  }

  subscribeTutor(tutorId, send) {
    if (!this.tutorSubs.has(tutorId)) this.tutorSubs.set(tutorId, new Set());
    const set = this.tutorSubs.get(tutorId);
    set.add(send);
    return () => set.delete(send);
  }

  notifyTutor(tutorId, event, data) {
    for (const send of this.tutorSubs.get(tutorId) ?? []) send(event, data);
  }

  liveSessionsForTutor(tutorId) {
    return [...this.live.values()].filter((s) => s.tutorId === tutorId && s.status !== 'ended');
  }
}
