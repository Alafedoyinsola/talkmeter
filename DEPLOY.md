# Deploying TalkMeter to a public server

Goal: a public **HTTPS** link (browsers only allow camera and microphone on HTTPS) that runs TalkMeter
in live mode with two Fiber testnet nodes on the same server.

Time: about 45 minutes, plus a few minutes waiting for the faucet and the channel.

---

## 1. Rent a small Linux server (~10 min)

Any provider works (Hetzner, DigitalOcean, Vultr, Linode, AWS Lightsail and so on).

| Setting | Choose |
|---|---|
| OS | **Ubuntu 24.04 LTS** |
| CPU / RAM | 1–2 vCPU, **2 GB RAM** (1 GB works but is tight with two Fiber nodes) |
| Disk | 20 GB+ |
| Architecture | x86_64 (the commands below use the x86_64 Fiber build) |
| Access | Add your SSH key when creating it |

Note the server's **public IP**, for example `203.0.113.10`.

**Domain:** if you don't have one, use the free `sslip.io` hostname that matches your IP. For
`203.0.113.10` it is **`203-0-113-10.sslip.io`**. It needs no setup, and HTTPS certificates work with it.
If you do own a domain, add an `A` record pointing to the IP and use that name instead.
Below, `talk.example.com` stands for whichever hostname you picked.

## 2. Prepare the server (~5 min)

```bash
ssh root@203.0.113.10

# updates, firewall, basic tools
apt update && apt -y upgrade
apt -y install curl git openssl ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
# Fiber RPC ports 8227/8237 stay closed: they must never be public.

# Node.js 24
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt -y install nodejs
node -v    # v24.x

# a non-root user that runs everything
adduser --system --group --home /opt/talkmeter talkmeter
```

## 3. Upload the code (~5 min)

**Option A: private GitHub repo (recommended).** You'll need it anyway, because judges must get private
access to the code. On your PC, in the project folder:

```powershell
git init
git add .
git commit -m "TalkMeter hackathon build"
gh repo create talkmeter --private --source . --push
```

`.gitignore` already excludes `.env`, `data/` and `fiber-nodes/`, so your local keys stay off GitHub.
Then on the server:

```bash
sudo -u talkmeter git clone https://github.com/<you>/talkmeter.git /opt/talkmeter/app
```

(A private repo needs a GitHub deploy key or a personal access token on the server.)

**Option B: copy directly** from your PC, without the local node data:

```powershell
scp -r server public scripts package.json .env.example README.md root@203.0.113.10:/opt/talkmeter/app/
```

then on the server run `chown -R talkmeter:talkmeter /opt/talkmeter/app`.

## 4. Install and configure the Fiber nodes (~5 min)

Use **fresh nodes on the server.** Don't copy your local `fiber-nodes` folder: a channel's state must
never run in two places at once.

```bash
cd /opt/talkmeter/app
mkdir -p fiber-nodes && cd fiber-nodes
curl -fLO https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-linux-portable.tar.gz
sha256sum fnn_v0.10.1-x86_64-linux-portable.tar.gz   # compare with the digest on the GitHub release page
tar -xzf fnn_v0.10.1-x86_64-linux-portable.tar.gz
./fnn --version                                     # fnn Fiber v0.10.1
cd ..
bash scripts/setup-nodes.sh                         # node-a/, node-b/, keys, password, start scripts
chown -R talkmeter:talkmeter /opt/talkmeter
```

If the archive puts `fnn` in a subfolder, move it up so the path is `fiber-nodes/fnn`.

## 5. Run everything as services (~5 min)

Create three systemd services so the app and both nodes start on boot and restart if they crash.

```bash
cat > /etc/systemd/system/fnn-a.service <<'EOF'
[Unit]
Description=Fiber node A (student / payer)
After=network-online.target
Wants=network-online.target

[Service]
User=talkmeter
WorkingDirectory=/opt/talkmeter/app/fiber-nodes
ExecStart=/opt/talkmeter/app/fiber-nodes/start-a.sh
Restart=on-failure
RestartSec=5
StandardOutput=append:/opt/talkmeter/app/fiber-nodes/node-a/fnn.log
StandardError=append:/opt/talkmeter/app/fiber-nodes/node-a/fnn.log

[Install]
WantedBy=multi-user.target
EOF

sed -e 's/node A (student \/ payer)/node B (tutor \/ payee)/' -e 's/start-a/start-b/' -e 's/node-a/node-b/g' \
  /etc/systemd/system/fnn-a.service > /etc/systemd/system/fnn-b.service

cat > /etc/systemd/system/talkmeter.service <<'EOF'
[Unit]
Description=TalkMeter web app
After=fnn-a.service fnn-b.service

[Service]
User=talkmeter
WorkingDirectory=/opt/talkmeter/app
ExecStart=/usr/bin/node server/index.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# app settings: live mode
sudo -u talkmeter cp /opt/talkmeter/app/.env.example /opt/talkmeter/app/.env
sed -i 's/^FIBER_MODE=mock/FIBER_MODE=live/' /opt/talkmeter/app/.env

systemctl daemon-reload
systemctl enable --now fnn-a fnn-b
sleep 10
cd /opt/talkmeter/app && sudo -u talkmeter npm run fiber:status
```

`fiber:status` should show both nodes with version 0.10.1, 2 or more peers, and a **"fund this" address** each.

## 6. Fund the nodes and open the channel (~10 min, mostly waiting)

1. Open https://faucet.nervos.org/ and claim **10,000 CKB** for node A's address, then again for node B's.
   (Node B puts 100 CKB of its own into the channel it accepts, so it needs some CKB too.)
2. Wait until `npm run fiber:status` shows the on-chain balances (usually 2–5 minutes).
3. Open the channel and test it:

```bash
cd /opt/talkmeter/app
sudo -u talkmeter npm run fiber:open-channel -- --ckb 1000   # waits until ChannelReady (~2 min)
sudo -u talkmeter npm run fiber:test-payment                 # expect: payment Success
systemctl enable --now talkmeter
journalctl -u talkmeter -n 20     # "payments: LIVE Fiber testnet", "channel A->B: 1 ready"
```

Lots of demo calls ahead? Fund a bigger channel (`--ckb 5000`). At 1 CKB/min, 900 CKB is about 15 hours of talk.

## 7. HTTPS with Caddy (~5 min)

Caddy gets a free Let's Encrypt certificate automatically.

```bash
apt -y install debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt update && apt -y install caddy

cat > /etc/caddy/Caddyfile <<'EOF'
talk.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:3000 {
        # live meter and call signalling use server-sent events: don't buffer them
        flush_interval -1
    }
}
EOF
systemctl reload caddy
```

Replace `talk.example.com` with your hostname (for example `203-0-113-10.sslip.io`). Open
`https://<hostname>`; the badge in the top bar should say **"Fiber testnet · live payments"**.

## 8. Check it before recording the demo

```bash
cd /opt/talkmeter/app && sudo -u talkmeter npm run smoke   # 10 checks, mock mode on a spare port
```

Then by hand, on **two devices** (laptop + phone on mobile data is the most convincing):

- [ ] Create a tutor on device 1, open the tutor link on device 2, start the call
- [ ] Join from the dashboard: video and audio work both ways
- [ ] The meter ticks every 10 s, and payment hashes appear in the feed
- [ ] Close the tutor's tab: the student's meter shows "Paused · participant away" within a second
- [ ] Reopen it: billing resumes, with no double charge
- [ ] Hang up: the receipt shows every payment, and `npm run fiber:status` matches the total

## Troubleshooting

| Symptom | Fix |
|---|---|
| Badge says "Demo mode" | `.env` still has `FIBER_MODE=mock` → edit it, then `systemctl restart talkmeter` |
| `cannot reach Fiber node` | `systemctl status fnn-a fnn-b`; read `fiber-nodes/node-a/fnn.log` |
| `fiber:open-channel` says no p2p address | Pass it explicitly: `--peer-addr /ip4/127.0.0.1/tcp/8238/p2p/<peer id>` (the peer ID is in `node-b/fnn.log`, line "Started listening tentacle") |
| Channel stuck before `ChannelReady` | Wait for testnet confirmations; check that both nodes have on-chain CKB |
| Payments fail with no route | `npm run fiber:status`: is the channel `ChannelReady`, and does node A have local balance? |
| Meter freezes, but the page works | A proxy is buffering the event stream → keep `flush_interval -1` in the Caddyfile |
| Video connects on Wi-Fi but not on some mobile or corporate networks | Strict NAT: add a TURN server (for example `coturn` on this server) and list it in `ICE` in `public/call.html` |
| Camera blocked | The page must be opened over `https://` |

## Security notes

- The two node keys and `fiber-nodes/.password` hold testnet funds only. Never reuse them for mainnet.
- Never open ports 8227 or 8237 in the firewall. Anyone reaching the Fiber RPC could move the channel funds.
- The tutor dashboard link contains the tutor's private key. Share only the `/tutor?id=…` link publicly.
