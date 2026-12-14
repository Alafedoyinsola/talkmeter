// TalkMeter HTTP server: JSON API, server-sent events, WebRTC signalling relay, static files.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { openDb } from './db.js';
import { createRail } from './rail.js';
import { SessionManager } from './billing.js';
import { ckbToShannons, formatCkb } from './fiber.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const db = openDb(config.dbPath);
db.closeOrphanSessions();
const rail = createRail(config);
const sessions = new SessionManager({ db, rail, config });

// ---------- helpers ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new HttpError(413, 'body too large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

function openSse(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    // no-transform + identity encoding stop proxies/CDNs (Cloudflare, nginx) from compressing and buffering the stream
    'cache-control': 'no-cache, no-transform',
    'content-encoding': 'identity',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();
  // a 2 KB comment pushes the first chunk past proxy buffer thresholds
  res.write(':' + ' '.repeat(2048) + '\n\nretry: 2000\n\n');
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  const cleanups = [() => clearInterval(ping)];
  req.on('close', () => cleanups.forEach((fn) => fn()));
  return { send, onClose: (fn) => cleanups.push(fn) };
}

const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

const publicTutor = (t) => ({
  id: t.id,
  name: t.name,
  headline: t.headline,
  rateShannonsPerMin: t.rate_shannons_per_min,
});

function requireTutorKey(key) {
  const t = key && db.tutorByKey(String(key));
  if (!t) throw new HttpError(403, 'invalid tutor key');
  return t;
}

function liveSessionOr404(id) {
  const s = sessions.get(id);
  if (!s) throw new HttpError(404, 'session not found or no longer live');
  return s;
}

// Who is calling? Students prove it with the per-session token, tutors with their tutor key.
function authRole(s, role, token) {
  if (role === 'student' && token && token === s.studentToken) return 'student';
  if (role === 'tutor') {
    const t = token && db.tutorByKey(String(token));
    if (t && t.id === s.tutorId) return 'tutor';
  }
  throw new HttpError(403, 'not a participant of this session');
}

// ---------- routes ----------

const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, handler });
};

route('GET', '/api/config', async () => ({
  mode: rail.mode,
  currency: 'CKB',
  network: 'testnet',
  tickSeconds: config.tickSeconds,
  heartbeatTimeoutMs: config.heartbeatTimeoutMs,
}));

route('GET', '/api/health', async () => {
  const info = await rail.info();
  const b = await rail.balances();
  return { ok: true, ...info, balances: { student: b.student.toString(), tutor: b.tutor.toString(), channels: b.channels } };
});

route('GET', '/api/wallet', async () => {
  const b = await rail.balances();
  return { mode: rail.mode, student: b.student.toString(), tutor: b.tutor.toString() };
});

route('POST', '/api/wallet/topup', async ({ body }) => {
  const ckb = Number(body.amountCkb);
  if (!(ckb > 0 && ckb <= 1000)) throw new HttpError(400, 'amountCkb must be between 0 and 1000');
  try {
    await rail.topUp(ckbToShannons(ckb));
  } catch (e) {
    throw new HttpError(409, e.message);
  }
  const b = await rail.balances();
  return { student: b.student.toString() };
});

route('GET', '/api/tutors', async () => db.listTutors().map(publicTutor));

route('POST', '/api/tutors', async ({ body }) => {
  const name = cleanText(body.name, 60);
  const headline = cleanText(body.headline, 140);
  const rate = Number(body.rateCkbPerMin);
  if (!name) throw new HttpError(400, 'name is required');
  if (!(rate > 0 && rate <= 100)) throw new HttpError(400, 'rateCkbPerMin must be between 0 and 100');
  const t = db.createTutor({
    id: randomBytes(5).toString('base64url'),
    key: randomBytes(18).toString('base64url'),
    name,
    headline,
    rate_shannons_per_min: ckbToShannons(rate).toString(),
    created_at: Date.now(),
  });
  return { tutor: publicTutor(t), key: t.key };
});

route('GET', '/api/tutors/:id', async ({ params }) => {
  const t = db.tutorById(params.id);
  if (!t) throw new HttpError(404, 'tutor not found');
  return publicTutor(t);
});

route('GET', '/api/dashboard', async ({ query }) => {
  const t = requireTutorKey(query.get('key'));
  const rows = db.sessionsForTutor(t.id);
  const startOfDay = new Date().setHours(0, 0, 0, 0);
  let total = 0n;
  let today = 0n;
  let seconds = 0;
  const list = rows.map((r) => {
    const live = sessions.get(r.id);
    const v = live ? sessions.view(live) : sessions.viewFromDb(r, t.name);
    total += BigInt(v.paid);
    if (r.created_at >= startOfDay) today += BigInt(v.paid);
    seconds += v.activeSeconds;
    return v;
  });
  let balance = null;
  try {
    balance = (await rail.balances()).tutor.toString();
  } catch { /* node offline: show without balance */ }
  return {
    tutor: publicTutor(t),
    mode: rail.mode,
    earnings: { total: total.toString(), today: today.toString(), seconds },
    channelBalance: balance,
    sessions: list,
  };
});

route('GET', '/api/dashboard/events', async ({ req, res, query }) => {
  const t = requireTutorKey(query.get('key'));
  const sse = openSse(req, res);
  sse.onClose(sessions.subscribeTutor(t.id, sse.send));
  for (const s of sessions.liveSessionsForTutor(t.id)) {
    if (s.status === 'waiting') sse.send('incoming_call', { sessionId: s.id, studentName: s.studentName });
  }
  return undefined; // keep open
});

route('POST', '/api/sessions', async ({ body }) => {
  const t = db.tutorById(String(body.tutorId ?? ''));
  if (!t) throw new HttpError(404, 'tutor not found');
  const studentName = cleanText(body.studentName, 60) || 'Student';
  const s = sessions.create(t, studentName);
  return { sessionId: s.id, token: s.studentToken };
});

route('GET', '/api/sessions/:id', async ({ params }) => {
  const live = sessions.get(params.id);
  let view;
  if (live) view = sessions.view(live);
  else {
    const row = db.sessionById(params.id);
    if (!row) throw new HttpError(404, 'session not found');
    view = sessions.viewFromDb(row, db.tutorById(row.tutor_id)?.name ?? 'Tutor');
  }
  const payments = db.paymentsForSession(params.id).map((p) => ({
    hash: p.payment_hash,
    amount: p.amount_shannons,
    fee: p.fee_shannons,
    status: p.status,
    error: p.error,
    at: p.created_at,
  }));
  return { ...view, payments };
});

route('GET', '/api/sessions/:id/events', async ({ req, res, params, query }) => {
  const s = liveSessionOr404(params.id);
  const role = authRole(s, query.get('role'), query.get('token'));
  sessions.heartbeat(s, role);
  const sse = openSse(req, res);
  sse.onClose(sessions.subscribe(s, role, sse.send));
  return undefined;
});

route('GET', '/api/sessions/:id/poll', async ({ params, query }) => {
  const live = sessions.get(params.id);
  if (!live) {
    // finished and evicted from memory: report the final state so the page can show the receipt
    const row = db.sessionById(params.id);
    if (!row) throw new HttpError(404, 'session not found');
    return { state: sessions.viewFromDb(row, db.tutorById(row.tutor_id)?.name ?? 'Tutor'), signals: [], lastSeq: 0 };
  }
  const role = authRole(live, query.get('role'), query.get('token'));
  sessions.heartbeat(live, role);
  return sessions.poll(live, role, Number(query.get('since') ?? -1));
});

route('POST', '/api/sessions/:id/heartbeat', async ({ params, body }) => {
  const s = liveSessionOr404(params.id);
  sessions.heartbeat(s, authRole(s, body.role, body.token));
  return { status: s.status };
});

// sent by navigator.sendBeacon when the call page closes: stop billing right away
route('POST', '/api/sessions/:id/leave', async ({ params, body }) => {
  const s = liveSessionOr404(params.id);
  s.presence[authRole(s, body.role, body.token)] = 0;
  return { ok: true };
});

route('POST', '/api/sessions/:id/signal', async ({ params, body }) => {
  const s = liveSessionOr404(params.id);
  const role = authRole(s, body.role, body.token);
  sessions.relaySignal(s, role, body.data ?? null);
  return { ok: true };
});

route('POST', '/api/sessions/:id/resume', async ({ params, body }) => {
  const s = liveSessionOr404(params.id);
  authRole(s, body.role, body.token);
  sessions.resume(s);
  return sessions.view(s);
});

route('POST', '/api/sessions/:id/end', async ({ params, body }) => {
  const s = liveSessionOr404(params.id);
  const role = authRole(s, body.role, body.token);
  sessions.end(s, role === 'student' ? 'student_hung_up' : 'tutor_hung_up');
  return sessions.view(s);
});

// ---------- static files ----------

async function serveStatic(pathname, res) {
  let p = pathname === '/' ? '/index.html' : pathname;
  if (!extname(p)) p += '.html'; // /call -> /call.html
  const file = normalize(join(PUBLIC_DIR, p));
  if (!file.startsWith(normalize(PUBLIC_DIR))) throw new HttpError(403, 'forbidden');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    throw new HttpError(404, 'not found');
  }
}

// ---------- server ----------

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) {
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'no such endpoint');
      const m = url.pathname.match(r.re);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const body = req.method === 'POST' ? await readBody(req) : {};
      const out = await r.handler({ req, res, params, query: url.searchParams, body });
      if (out !== undefined) json(res, 200, out);
      return;
    }
    if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
    await serveStatic(url.pathname, res);
  } catch (e) {
    const status = e.status ?? 502;
    if (!e.status) console.error(`[http] ${req.method} ${url.pathname}:`, e.message);
    if (!res.headersSent) json(res, status, { error: e.message });
    else res.end();
  }
});

server.listen(config.port, () => {
  console.log(`TalkMeter running on http://localhost:${config.port}`);
  console.log(`  payments: ${config.mode === 'live' ? 'LIVE Fiber testnet' : 'MOCK (simulated)'}`);
  console.log(`  billing: ${config.tickSeconds}s slices, paid in advance`);
  if (config.mode === 'live') {
    rail
      .balances()
      .then((b) =>
        console.log(`  channel A->B: ${b.channels} ready, student ${formatCkb(b.student)} CKB, tutor ${formatCkb(b.tutor)} CKB`),
      )
      .catch((e) => console.warn(`  ⚠ Fiber check failed: ${e.message}`));
  }
});
