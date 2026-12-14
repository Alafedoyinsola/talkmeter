// Sends one keysend payment A -> B exactly the way the app does, and prints balances before/after.
//   npm run fiber:test-payment -- --ckb 0.5
import { config } from '../server/config.js';
import { createRail } from '../server/rail.js';
import { ckbToShannons, formatCkb } from '../server/fiber.js';

const i = process.argv.indexOf('--ckb');
const amount = ckbToShannons(i > -1 ? process.argv[i + 1] : 0.5);
const rail = createRail({ ...config, mode: 'live' });

const show = (label, b) =>
  console.log(`${label}: student ${formatCkb(b.student)} CKB | tutor ${formatCkb(b.tutor)} CKB | ${b.channels} ready channel(s)`);

const before = await rail.balances();
show('before', before);
if (!before.channels) {
  console.error('No ready channel A -> B. Run: npm run fiber:open-channel');
  process.exit(1);
}

const t0 = Date.now();
const r = await rail.pay(amount);
console.log(`payment ${r.status} in ${Date.now() - t0} ms  hash ${r.hash}  fee ${formatCkb(r.fee)} CKB${r.error ? '  error: ' + r.error : ''}`);

show('after ', await rail.balances());
process.exit(r.status === 'Success' ? 0 : 1);
