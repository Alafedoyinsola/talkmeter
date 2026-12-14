// Minimal JSON-RPC client for a Fiber Network Node (FNN).
// Numeric amounts (u64/u128) travel as 0x-prefixed hex strings.

let nextId = 0;

export async function rpc(url, method, params = []) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++nextId, method, params }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error(`${method}: cannot reach Fiber node at ${url} (${e.cause?.code || e.message})`);
  }
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} from ${url}`);
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message || JSON.stringify(body.error)}`);
  return body.result;
}

export const toHex = (n) => '0x' + BigInt(n).toString(16);
export const fromHex = (v) => (v === null || v === undefined ? 0n : BigInt(v));

export const SHANNONS_PER_CKB = 100_000_000n;
export const ckbToShannons = (ckb) => BigInt(Math.round(Number(ckb) * 1e8));
export function formatCkb(shannons) {
  const s = BigInt(shannons);
  const neg = s < 0n;
  const abs = neg ? -s : s;
  const whole = abs / SHANNONS_PER_CKB;
  const frac = (abs % SHANNONS_PER_CKB).toString().padStart(8, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

// Channel state arrives as { state_name, state_flags } (or a bare string in some versions).
export function channelStateName(ch) {
  const st = ch?.state;
  const name = typeof st === 'string' ? st : st?.state_name ?? '';
  return String(name);
}
export const isChannelReady = (ch) =>
  channelStateName(ch).replace(/_/g, '').toLowerCase() === 'channelready';

export function fiberClient(url) {
  const call = (method, params) => rpc(url, method, params);
  return {
    url,
    nodeInfo: () => call('node_info', []),
    connectPeer: (address) => call('connect_peer', [{ address }]),
    listPeers: () => call('list_peers', []),
    openChannel: (p) => call('open_channel', [p]),
    listChannels: (pubkey) => call('list_channels', [pubkey ? { pubkey } : {}]),
    sendPayment: (p) => call('send_payment', [p]),
    getPayment: (payment_hash) => call('get_payment', [{ payment_hash }]),
  };
}
