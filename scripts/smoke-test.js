// End-to-end check of the billing engine in mock mode, with short timings.
// Starts its own server on a spare port with a throwaway database.
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const dbPath = join(tmpdir(), `talkmeter-smoke-${Date.now()}.db`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    FIBER_MODE: 'mock',
    TICK_SECONDS: '2',
    HEARTBEAT_TIMEOUT_MS: '2500',
    ABANDON_MS: '60000',
    MOCK_START_BALANCE_CKB: '1',
    DB_PATH: dbPath,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data.error}`);
  return data;
}

let passed = 0;
const check = (name, fn) => {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

try {
  for (let i = 0; i < 50; i++) {
    try { await api('GET', '/api/config'); break; } catch { await sleep(100); }
  }

  // rate 6 CKB/min, 2s slices -> 0.2 CKB per payment; balance 1 CKB -> exactly 5 payments
  const { tutor, key } = await api('POST', '/api/tutors', { name: 'Ada', headline: 'English', rateCkbPerMin: 6 });
  const { sessionId, token } = await api('POST', '/api/sessions', { tutorId: tutor.id, studentName: 'Bo' });

  let s = await api('GET', `/api/sessions/${sessionId}`);
  check('new session waits for tutor, nothing charged', () => {
    assert.equal(s.status, 'waiting');
    assert.equal(s.paymentCount, 0);
  });

  // both sides send heartbeats
  let beating = true;
  const beat = async () => {
    while (beating) {
      await api('POST', `/api/sessions/${sessionId}/heartbeat`, { role: 'student', token });
      await api('POST', `/api/sessions/${sessionId}/heartbeat`, { role: 'tutor', token: key });
      await sleep(500);
    }
  };
  const beatLoop = beat().catch(() => {});

  await sleep(1800);
  s = await api('GET', `/api/sessions/${sessionId}`);
  check('call goes active and first slice is paid up front', () => {
    assert.equal(s.status, 'active');
    assert.equal(s.paymentCount, 1);
    assert.equal(s.paid, '20000000');
  });

  await sleep(11000);
  s = await api('GET', `/api/sessions/${sessionId}`);
  check('balance runs out -> paused for low balance after 5 payments', () => {
    assert.equal(s.status, 'paused');
    assert.equal(s.pauseReason, 'low_balance');
    assert.equal(s.paymentCount, 5);
    assert.equal(s.paid, '100000000');
  });

  await api('POST', '/api/wallet/topup', { amountCkb: 1 });
  await api('POST', `/api/sessions/${sessionId}/resume`, { role: 'student', token });
  await sleep(1500);
  s = await api('GET', `/api/sessions/${sessionId}`);
  check('top-up + resume continues billing', () => {
    assert.equal(s.status, 'active');
    assert.ok(s.paymentCount >= 6 && s.paymentCount <= 7, `count ${s.paymentCount}`);
  });

  // tutor's browser disappears: billing must pause without charging more
  beating = false;
  await beatLoop;
  const countBefore = s.paymentCount;
  const keepStudent = (async () => {
    for (let i = 0; i < 12; i++) {
      await api('POST', `/api/sessions/${sessionId}/heartbeat`, { role: 'student', token });
      await sleep(500);
    }
  })();
  await keepStudent;
  s = await api('GET', `/api/sessions/${sessionId}`);
  check('tutor drops -> paused (peer_away), at most one extra slice', () => {
    assert.equal(s.status, 'paused');
    assert.equal(s.pauseReason, 'peer_away');
    assert.ok(s.paymentCount <= countBefore + 1, `paid ${s.paymentCount - countBefore} extra`);
  });

  // tutor reconnects with a live event stream, then closes the tab: pause at once, but don't end the call
  const ctrl = new AbortController();
  const stream = await fetch(`${BASE}/api/sessions/${sessionId}/events?role=tutor&token=${key}`, { signal: ctrl.signal });
  stream.body.getReader().read().catch(() => {});
  for (let i = 0; i < 4; i++) {
    await api('POST', `/api/sessions/${sessionId}/heartbeat`, { role: 'student', token });
    await sleep(500);
  }
  s = await api('GET', `/api/sessions/${sessionId}`);
  check('tutor back -> billing resumes', () => assert.equal(s.status, 'active'));
  ctrl.abort();
  for (let i = 0; i < 6; i++) {
    await api('POST', `/api/sessions/${sessionId}/heartbeat`, { role: 'student', token });
    await sleep(500);
  }
  s = await api('GET', `/api/sessions/${sessionId}`);
  check('tab closed -> paused immediately, call kept open for the grace period', () => {
    assert.equal(s.status, 'paused');
    assert.equal(s.pauseReason, 'peer_away');
  });

  // polling path (used when a proxy holds back the event stream)
  const cursor = await api('GET', `/api/sessions/${sessionId}/poll?role=tutor&token=${key}&since=-1`);
  await api('POST', `/api/sessions/${sessionId}/signal`, { role: 'student', token, data: { type: 'ping', n: 1 } });
  const polled = await api('GET', `/api/sessions/${sessionId}/poll?role=tutor&token=${key}&since=${cursor.lastSeq}`);
  const own = await api('GET', `/api/sessions/${sessionId}/poll?role=student&token=${token}&since=${cursor.lastSeq}`);
  check('polling delivers state and only new signals meant for you', () => {
    assert.equal(cursor.signals.length, 0);
    assert.deepEqual(polled.signals, [{ type: 'ping', n: 1 }]);
    assert.equal(own.signals.length, 0);
    assert.equal(polled.state.id, sessionId);
  });

  s = await api('POST', `/api/sessions/${sessionId}/end`, { role: 'student', token });
  const receipt = await api('GET', `/api/sessions/${sessionId}`);
  check('hang-up ends call; receipt lists every payment', () => {
    assert.equal(receipt.status, 'ended');
    assert.equal(receipt.endReason, 'student_hung_up');
    assert.equal(receipt.payments.filter((p) => p.status === 'Success').length, receipt.paymentCount);
  });

  const dash = await api('GET', `/api/dashboard?key=${key}`);
  check('tutor dashboard shows earnings', () => {
    assert.equal(dash.earnings.total, receipt.paid);
  });

  let denied = false;
  try { await api('POST', `/api/sessions/${sessionId}/heartbeat`, { role: 'student', token: 'nope' }); }
  catch (e) { denied = /403|404/.test(e.message); }
  check('bad token rejected', () => assert.ok(denied));

  console.log(`\nAll ${passed} checks passed.`);
} catch (e) {
  console.error('\nSMOKE TEST FAILED:', e.message);
  process.exitCode = 1;
} finally {
  server.kill();
  await sleep(200);
  for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) rmSync(f, { force: true });
}
