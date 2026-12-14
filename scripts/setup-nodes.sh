#!/usr/bin/env bash
# Prepares two Fiber Network Nodes (FNN) on CKB testnet for TalkMeter:
#   node A (student / payer)  RPC 127.0.0.1:8227  p2p 8228
#   node B (tutor / payee)    RPC 127.0.0.1:8237  p2p 8238
#
# Run on Linux, macOS or WSL (FNN release binaries are built for those).
# Prerequisite: put the `fnn` binary from https://github.com/nervosnetwork/fiber/releases
# into ./fiber-nodes/ (or on your PATH).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)/fiber-nodes"
CONFIG_URL="https://raw.githubusercontent.com/nervosnetwork/fiber/develop/config/testnet/config.yml"
mkdir -p "$ROOT"
cd "$ROOT"

FNN="./fnn"
[ -x "$FNN" ] || FNN="$(command -v fnn || true)"
if [ -z "$FNN" ]; then
  echo "✕ fnn binary not found. Download the release for your OS from"
  echo "  https://github.com/nervosnetwork/fiber/releases and put 'fnn' in $ROOT"
  exit 1
fi
echo "using $FNN ($("$FNN" --version 2>/dev/null || echo 'version unknown'))"

# prefer the config shipped with the fnn release (matches its version); else fetch from the repo
if [ ! -f config.testnet.yml ]; then
  if [ -f config/testnet/config.yml ]; then cp config/testnet/config.yml config.testnet.yml
  else curl -fsSL "$CONFIG_URL" -o config.testnet.yml; fi
fi

make_node () {
  local name=$1 rpc_port=$2 p2p_port=$3
  mkdir -p "$name/ckb"
  sed -e "s#127.0.0.1:8227#127.0.0.1:${rpc_port}#" \
      -e "s#/ip4/0.0.0.0/tcp/8228#/ip4/0.0.0.0/tcp/${p2p_port}#" \
      config.testnet.yml > "$name/config.yml"
  if [ ! -f "$name/ckb/key" ]; then
    # fresh testnet-only key for this node's on-chain funds
    openssl rand -hex 32 | tr -d '\r\n' > "$name/ckb/key"
    chmod 600 "$name/ckb/key"
  fi
  echo "✓ $name: RPC 127.0.0.1:${rpc_port}, p2p ${p2p_port}"
}

make_node node-a 8227 8228
make_node node-b 8237 8238

if [ ! -f .password ]; then
  openssl rand -hex 16 | tr -d '\r\n' > .password
  chmod 600 .password
fi

cat > start-a.sh <<EOF
#!/usr/bin/env bash
cd "$ROOT" && FIBER_SECRET_KEY_PASSWORD="\$(cat .password)" RUST_LOG=info exec "$FNN" -c node-a/config.yml -d node-a
EOF
cat > start-b.sh <<EOF
#!/usr/bin/env bash
cd "$ROOT" && FIBER_SECRET_KEY_PASSWORD="\$(cat .password)" RUST_LOG=info exec "$FNN" -c node-b/config.yml -d node-b
EOF
chmod +x start-a.sh start-b.sh

cat <<'EOF'

Next steps
  1. Start each node in its own terminal:
       ./fiber-nodes/start-a.sh
       ./fiber-nodes/start-b.sh
  2. npm run fiber:status          -> shows each node's testnet "fund this" address
  3. Claim testnet CKB at https://faucet.nervos.org/ for node A (and a little for node B)
  4. npm run fiber:open-channel -- --ckb 1000
  5. npm run fiber:test-payment
  6. FIBER_MODE=live npm start

These keys are testnet-only. Never put mainnet funds on them.
EOF
