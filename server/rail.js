// "Payment rail": the thing that actually moves money for each billing tick.
//  - mock: in-memory balances, for UI work without Fiber nodes
//  - live: keysend payments from node A (student) to node B (tutor) over Fiber testnet
import { randomBytes } from 'node:crypto';
import { fiberClient, toHex, fromHex, isChannelReady, ckbToShannons } from './fiber.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createRail(config) {
  return config.mode === 'live' ? liveRail(config) : mockRail(config);
}

function mockRail(config) {
  let student = ckbToShannons(config.mockStartBalanceCkb);
  let tutor = 0n;
  const fakeHash = () => '0x' + randomBytes(32).toString('hex');

  return {
    mode: 'mock',
    async balances() {
      return { student, tutor };
    },
    async pay(amount) {
      await sleep(120 + Math.random() * 200);
      if (Math.random() < config.mockFailRate) {
        return { hash: fakeHash(), status: 'Failed', fee: 0n, error: 'simulated route failure' };
      }
      if (amount > student) {
        return { hash: fakeHash(), status: 'Failed', fee: 0n, error: 'insufficient channel balance' };
      }
      student -= amount;
      tutor += amount;
      return { hash: fakeHash(), status: 'Success', fee: 0n, error: null };
    },
    async topUp(amount) {
      student += amount;
    },
    async info() {
      return { mode: 'mock' };
    },
  };
}

function liveRail(config) {
  const A = fiberClient(config.studentRpc);
  const B = fiberClient(config.tutorRpc);
  let tutorPubkey = null;

  async function getTutorPubkey() {
    if (!tutorPubkey) tutorPubkey = (await B.nodeInfo()).pubkey;
    return tutorPubkey;
  }

  async function readyChannels() {
    const { channels = [] } = await A.listChannels(await getTutorPubkey());
    return channels.filter((c) => isChannelReady(c) && c.enabled !== false);
  }

  return {
    mode: 'live',
    async balances() {
      const chans = await readyChannels();
      let student = 0n;
      let tutor = 0n;
      for (const c of chans) {
        student += fromHex(c.local_balance);
        tutor += fromHex(c.remote_balance);
      }
      return { student, tutor, channels: chans.length };
    },
    async pay(amount) {
      const sent = await A.sendPayment({
        target_pubkey: await getTutorPubkey(),
        amount: toHex(amount),
        keysend: true,
      });
      const hash = sent.payment_hash;
      let p = sent;
      const deadline = Date.now() + 15000;
      while ((p.status === 'Created' || p.status === 'Inflight') && Date.now() < deadline) {
        await sleep(300);
        p = await A.getPayment(hash);
      }
      if (p.status === 'Success') {
        return { hash, status: 'Success', fee: fromHex(p.fee), error: null };
      }
      const pending = p.status === 'Created' || p.status === 'Inflight';
      return {
        hash,
        status: pending ? 'Pending' : 'Failed',
        fee: 0n,
        error: p.failed_error || (pending ? 'payment still in flight after 15s' : 'payment failed'),
      };
    },
    async topUp() {
      throw new Error(
        'In live mode, top up by funding a bigger channel: npm run fiber:open-channel -- --ckb 2000',
      );
    },
    async info() {
      const [a, b] = await Promise.all([A.nodeInfo(), B.nodeInfo()]);
      return {
        mode: 'live',
        student: { pubkey: a.pubkey, version: a.version, rpc: A.url },
        tutor: { pubkey: b.pubkey, version: b.version, rpc: B.url },
      };
    },
  };
}
