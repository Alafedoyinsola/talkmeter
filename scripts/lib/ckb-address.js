// Encode a CKB lock script as a full-format (bech32m) address, so we can show
// where to send faucet funds for each Fiber node. No dependencies.

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M_CONST = 0x2bc830a3;

function polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

const hrpExpand = (hrp) => [
  ...[...hrp].map((c) => c.charCodeAt(0) >> 5),
  0,
  ...[...hrp].map((c) => c.charCodeAt(0) & 31),
];

function convertBits(data, from, to) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
}

function bech32mEncode(hrp, bytes) {
  const data = convertBits(bytes, 8, 5);
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ BECH32M_CONST;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...checksum].map((d) => CHARSET[d]).join('');
}

const HASH_TYPE = { data: 0, type: 1, data1: 2, data2: 4 };
const hexBytes = (h) => [...Buffer.from(String(h).replace(/^0x/, ''), 'hex')];

export function scriptToAddress(script, network = 'testnet') {
  const ht = HASH_TYPE[script.hash_type];
  if (ht === undefined) throw new Error(`unknown hash_type ${script.hash_type}`);
  const payload = [0x00, ...hexBytes(script.code_hash), ht, ...hexBytes(script.args)];
  return bech32mEncode(network === 'mainnet' ? 'ckb' : 'ckt', payload);
}
