// Shows both Fiber nodes: identity, on-chain funding address + balance, peers, channels.
//   npm run fiber:status
import { config } from '../server/config.js';
import { fiberClient, rpc, fromHex, formatCkb, channelStateName } from '../server/fiber.js';
import { scriptToAddress } from './lib/ckb-address.js';

const CKB_RPC = process.env.CKB_RPC_URL || 'https://testnet.ckbapp.dev/';

async function onChainBalance(lock) {
  try {
    const r = await rpc(CKB_RPC, 'get_cells_capacity', [{ script: lock, script_type: 'lock' }]);
    return formatCkb(fromHex(r?.capacity)) + ' CKB';
  } catch (e) {
    return `unknown (${e.message})`;
  }
}

async function show(label, url) {
  console.log(`\n=== ${label}  (${url})`);
  const node = fiberClient(url);
  let info;
  try {
    info = await node.nodeInfo();
  } catch (e) {
    console.log(`  ✕ ${e.message}`);
    return null;
  }
  const lock = info.default_funding_lock_script;
  console.log(`  version     ${info.version}`);
  console.log(`  pubkey      ${info.pubkey}`);
  for (const a of info.addresses ?? []) console.log(`  p2p addr    ${a}`);
  if (lock) {
    console.log(`  fund this   ${scriptToAddress(lock, 'testnet')}`);
    console.log(`  on-chain    ${await onChainBalance(lock)}`);
  }
  console.log(`  peers       ${Number(fromHex(info.peers_count))}`);
  const { channels = [] } = await node.listChannels();
  if (!channels.length) console.log('  channels    none');
  for (const c of channels) {
    console.log(
      `  channel     ${c.channel_id.slice(0, 12)}…  ${channelStateName(c).padEnd(22)} ` +
        `local ${formatCkb(fromHex(c.local_balance))} / remote ${formatCkb(fromHex(c.remote_balance))} CKB` +
        `  peer ${String(c.pubkey).slice(0, 10)}…`,
    );
  }
  return info;
}

await show('Node A — student (payer)', config.studentRpc);
await show('Node B — tutor (payee)', config.tutorRpc);
console.log('\nFaucet: https://faucet.nervos.org/  (send testnet CKB to each "fund this" address)');
