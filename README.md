# TalkMeter

**Pay-per-second video calls for independent tutors, settled over [Fiber Network](https://www.fiber.world/).**

A student opens a tutor's link and starts a call. While **both** people are on the call, the student pays in
small slices (default: every 10 seconds) through a Fiber payment channel. Hang up, close the tab or lose the
connection, and billing stops. No invoices, no platform cut, and a no-show costs nothing.

Built for *Show Me the Use Case: Fiber Network Product Hackathon* (CKBoost, Dec 2026).

## Hosted demo

**https://talkmeter.onrender.com** runs in demo mode (simulated payments; every page says so).
Real Fiber testnet payments are shown in the demo video and can be run locally (see Live mode below).

- Free hosting: the first visit after ~15 minutes idle takes up to a minute to wake up.
- Data resets whenever the service restarts, so try the whole flow in one sitting:
  1. Create a tutor link on the home page.
  2. Open the student link in a second window (or another device) and start the call.
  3. Join from the tutor dashboard, watch the meter and payments, then hang up for the receipt.

## Quick start (demo mode, no Fiber nodes needed)

Requires Node.js 22.13+ (uses the built-in `node:sqlite`; no npm dependencies).

```bash
cp .env.example .env      # FIBER_MODE=mock
npm start                 # http://localhost:3000
npm run smoke             # end-to-end billing test (8 checks)
```

Try it on one machine: create a tutor on the home page, open the tutor link in a **second browser window**,
start a call, then press **Join** on the tutor dashboard. Every page shows a badge that says whether payments
are simulated or real.

## Live mode: real Fiber testnet payments

TalkMeter talks to two Fiber Network Nodes (FNN): **node A** pays (student) and **node B** receives (tutor).

**Windows:** FNN v0.10.1 ships `fnn_v0.10.1-x86_64-windows.tar.gz`. Extract it into `fiber-nodes\`, create
`node-a` and `node-b` (configs from `config/testnet/config.yml`: node B uses RPC 8237 and p2p 8238; each has a
64-hex-character `ckb\key` with no trailing newline; the password goes in `fiber-nodes\.password`), then run
`powershell -File scripts\start-nodes.ps1` and continue from `npm run fiber:status` below.

```bash
# Linux / macOS / WSL, with the fnn release binary placed in ./fiber-nodes/
bash scripts/setup-nodes.sh             # creates node-a / node-b configs and testnet keys
./fiber-nodes/start-a.sh                # terminal 1
./fiber-nodes/start-b.sh                # terminal 2
npm run fiber:status                    # shows each node's testnet funding address
#   -> claim testnet CKB at https://faucet.nervos.org/ for node A (and some for node B)
npm run fiber:open-channel -- --ckb 1000
npm run fiber:test-payment              # one real keysend payment A -> B
FIBER_MODE=live npm start
```

**Public hosting (HTTPS, live mode, systemd services):** see [DEPLOY.md](DEPLOY.md).

**Quick public link from your own PC** (free, no account; only works while the PC is on):

```bash
cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:3000
# prints https://<random-words>.trycloudflare.com : a new address each time it starts
```

Free quick tunnels hold back server-sent events, so the call room automatically switches to polling once a
second when the event stream stays silent for 4 seconds. The dashboard refreshes every 5 seconds.

## How billing works

```
both heartbeats fresh?  ──no──▶ paused (peer_away): no charges
        │yes
active time ≥ paid-for time? ──yes──▶ keysend 1 slice A ─▶ B over Fiber
        │                                   │ success: +1 slice of covered time
        │                                   │ fails twice / still in flight: paused (payment_failed)
balance < 1 slice? ──▶ paused (low_balance) until top-up + resume
```

* **Pay in advance, one slice at a time.** The tutor never works unpaid, and the student can lose at most one
  unused slice (10 s by default).
* **Pauses never double-charge.** Resuming uses paid-for time first.
* **Presence = heartbeats** (from a Web Worker, so background tabs keep beating) **plus the live event
  stream.** Closing the tab stops billing immediately; a silent network drop stops it within `HEARTBEAT_TIMEOUT_MS`.
* **A payment still in flight is never retried automatically**, so it can't be paid twice.

## Architecture

| Part | File |
|---|---|
| HTTP API, server-sent events, WebRTC signalling relay, static files | `server/index.js` |
| Billing engine (presence, slices, pauses, receipts) | `server/billing.js` |
| Payment rail: `mock` or `live` (Fiber keysend + `get_payment` polling) | `server/rail.js` |
| Fiber JSON-RPC client | `server/fiber.js` |
| SQLite storage (tutors, sessions, payments) | `server/db.js` |
| Pages: home, tutor profile, call room, receipt, tutor dashboard | `public/` |
| Fiber setup: node configs, status, open channel, test payment | `scripts/` |

Video is peer-to-peer WebRTC (public STUN). Behind strict corporate NATs a TURN server would be needed.

## What is real and what is not (hackathon scope)

| | Status |
|---|---|
| Fiber testnet payments per slice (live mode) | ✅ Real |
| Billing engine, presence detection, receipts, dashboard | ✅ Real |
| Peer-to-peer video | ✅ Real |
| Student wallet | ⚠️ The server operates node A for the student, which is a custodial setup. All students share it. |
| One tutor node | ⚠️ All tutors receive into node B. |
| Top-up in demo mode | ⚠️ Simulated. In live mode you top up by funding a bigger channel. |
| Fiat on/off-ramp | ❌ Not built |

**Roadmap:** each student pays from a Fiber node or wallet they control, and each tutor has a node → USDT or
RUSD stablecoin pricing → scheduling and booking → mobile → other professions paid by the minute (coaching,
legal, therapy).

## Configuration

See [`.env.example`](.env.example). Key settings: `FIBER_MODE`, `FIBER_STUDENT_RPC`, `FIBER_TUTOR_RPC`,
`TICK_SECONDS`, `HEARTBEAT_TIMEOUT_MS`.
