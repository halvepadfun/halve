# Running HALVE on a server

One Linux x86-64 machine with 2 CPUs, 4 GB of memory and 40 GB of disk is enough to start. The site, the API, the indexer and the worker run as one service; every token with an active worker adds a process.

The service starts closed: with `HALVE_MAINNET=disabled` it needs no key, no SOL and signs nothing.

## Install

You need Node.js 24, Python 3 to build the archive, and [Caddy](https://caddyserver.com/) for HTTPS.

```bash
# on your computer: only runtime files go in, never a working folder
node ops/package-vps.mjs HALVE-VPS.tar.gz
```

```bash
# on the server, as root, into an empty folder
useradd --system --user-group --shell /usr/sbin/nologin halve
install -d -m 755 /opt/halve /etc/halve
tar -xzf HALVE-VPS.tar.gz -C /opt/halve --strip-components=1 --no-same-owner
cd /opt/halve && npm ci --omit=dev --ignore-scripts
install -d -m 700 -o halve -g halve .mainnet
install -m 600 ops/mainnet.env.example /etc/halve/mainnet.env
cp ops/halve.service /etc/systemd/system/
```

In `/etc/halve/mainnet.env` set `HALVE_ORIGIN` to your exact address (`https://example.org`, no slash at the end) and leave `HALVE_KEY_FILE` empty. Put your domain into [`Caddyfile`](Caddyfile), check the path to Node in [`halve.service`](halve.service), and start:

```bash
systemctl daemon-reload && systemctl enable --now halve
node ops/check-closed.mjs                          # locally
node ops/check-closed.mjs https://example.org      # through your domain
```

It should print `HALVE closed launch verified`. Node listens on `127.0.0.1:4174` only. Keep it that way: the outside world needs ports 80 and 443. The proxy has to pass the original `Host`.

## Settings

| Variable | |
|---|---|
| `HALVE_MAINNET` | `enabled` allows real operations after a restart. Anything else keeps the service closed. |
| `HALVE_ORIGIN` | The site's exact HTTPS address |
| `HALVE_MAINNET_RPC` | Your own Solana Mainnet RPC. `node --env-file=/etc/halve/mainnet.env ops/rpc-check.mjs` tests it without signing anything. |
| `HALVE_KEY_FILE` | The operator key. Keys of every launch are derived from it. |
| `HALVE_CREATORS` | Wallets allowed to launch, separated by commas. `public` opens it to everyone; each launch spends from the operator's reserve. |
| `PINATA_JWT` | Uploads images and metadata to IPFS |
| `HALVE_OFFICIAL_MINT` | HALVE's own coin. The only mint marked as the official launch, and the address on the front page |
| `HALVE_MAX_TOKENS` | How many launched tokens the server serves, 25 by default. Each one keeps a worker process of about 90 MB. |
| `MIN_CLAIM_LAMPORTS` | How much has to build up before fees are collected |

## Before turning it on

- Create the operator key once with `node setup-mainnet.mjs` and keep an encrypted backup of the key **and** of `.mainnet`. Losing the key means losing access to the pools' fees.
- Fund the operator with at least 0.05 SOL. It is a working balance, not a place to keep money.
- Never run two workers for the same pools.
- Keep keys, `.env` files, databases and logs out of Git and out of `public/`.
- When updating, replace the code and keep `/etc/halve` and `.mainnet`.
