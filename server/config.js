// Loads .env (if present) and exposes typed settings.
try { process.loadEnvFile(); } catch { /* no .env file: use defaults */ }

const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(env.PORT, 3000),
  mode: (env.FIBER_MODE || 'mock').toLowerCase(),
  studentRpc: env.FIBER_STUDENT_RPC || 'http://127.0.0.1:8227',
  tutorRpc: env.FIBER_TUTOR_RPC || 'http://127.0.0.1:8237',
  tickSeconds: num(env.TICK_SECONDS, 10),
  heartbeatTimeoutMs: num(env.HEARTBEAT_TIMEOUT_MS, 15000),
  abandonMs: num(env.ABANDON_MS, 90000),
  noShowMs: num(env.NO_SHOW_MS, 600000),
  mockStartBalanceCkb: num(env.MOCK_START_BALANCE_CKB, 50),
  mockFailRate: num(env.MOCK_FAIL_RATE, 0),
  dbPath: env.DB_PATH || 'data/talkmeter.db',
};

if (!['mock', 'live'].includes(config.mode)) {
  throw new Error(`FIBER_MODE must be "mock" or "live", got "${config.mode}"`);
}
