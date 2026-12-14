// Connects node A to node B and opens a funded channel A -> B, then waits until it is ready.
//   npm run fiber:open-channel -- --ckb 1000
import { readFileSync } from 'node:fs';
import { config } from '../server/config.js';
import { fiberClient, toHex, fromHex, formatCkb, ckbToShannons, isChannelReady, channelStateName } from '../server/fiber.js';

const arg = (name, d) => {
  const i = process.argv.indexOf('--' + name);
  return i > -1 ? process.argv[i + 1] : d;
};
const fundingCkb = Number(arg('ckb', 1000));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const A = fiberClient(config.studentRpc);
const B = fiberClient(config.tutorRpc);

const [a, b] = await Promise.all([A.nodeInfo(), B.nodeInfo()]);
console.log(`A ${a.pubkey}\nB ${b.pubkey}`);

const autoAcceptMin = fromHex(b.open_channel_auto_accept_min_ckb_funding_amount);
if (autoAcceptMin && ckbToShannons(fundingCkb) < autoAcceptMin) {
  console.warn(`⚠ Node B only auto-accepts channels of at least ${formatCkb(autoAcceptMin)} CKB. Use --ckb ${formatCkb(autoAcceptMin)} or more.`);
}

// 1) connect A -> B over p2p (localhost)
// Node B only reports announced addresses; a local node listening on 0.0.0.0 announces none.
// Fall back to --peer-addr, then to the listening address node B printed in its log.
function addrFromLog() {
  try {
    const log = readFileSync(new URL('../fiber-nodes/node-b/fnn.log', import.meta.url), 'utf8');
    return log.match(/\/ip4\/[\d.]+\/tcp\/\d+\/p2p\/\w+/)?.[0];
  } catch {
    return undefined;
  }
}
const addr = [arg('peer-addr'), ...(b.addresses ?? []), addrFromLog()]
  .filter(Boolean)
  .map((x) => x.replace('/ip4/0.0.0.0/', '/ip4/127.0.0.1/'))
  .find((x) => x.includes('/p2p/') && !x.includes('/ws/'));
if (!addr) throw new Error('No p2p address for node B. Pass --peer-addr /ip4/127.0.0.1/tcp/8238/p2p/<peer id from its log>');
console.log(`connecting A -> ${addr}`);
await A.connectPeer(addr);
await sleep(3000);

// 2) open the channel (public so pathfinding sees it)
const existing = (await A.listChannels(b.pubkey)).channels ?? [];
if (existing.some(isChannelReady)) {
  console.log('A ready channel A -> B already exists. Opening another one adds capacity.');
}
console.log(`opening channel with ${fundingCkb} CKB…`);
const { temporary_channel_id } = await A.openChannel({
  pubkey: b.pubkey,
  funding_amount: toHex(ckbToShannons(fundingCkb)),
  public: true,
});
console.log(`temporary channel id ${temporary_channel_id}`);

// 3) wait for the funding transaction to confirm on CKB testnet
const started = Date.now();
let last = '';
while (Date.now() - started < 15 * 60 * 1000) {
  const { channels = [] } = await A.listChannels(b.pubkey);
  const ready = channels.find(isChannelReady);
  const states = channels.map(channelStateName).join(', ');
  if (states !== last) {
    console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${states || 'no channel yet'}`);
    last = states;
  }
  if (ready && channels.filter(isChannelReady).length > existing.filter(isChannelReady).length) {
    console.log(`\n✓ Channel ready: ${ready.channel_id}`);
    console.log(`  A local ${formatCkb(fromHex(ready.local_balance))} CKB, B ${formatCkb(fromHex(ready.remote_balance))} CKB`);
    console.log('  Next: npm run fiber:test-payment');
    process.exit(0);
  }
  await sleep(5000);
}
console.error('Timed out after 15 minutes. Check both nodes\' logs and on-chain balance (npm run fiber:status).');
process.exit(1);
