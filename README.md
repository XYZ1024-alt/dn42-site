# XYZ1024 DN42 Portal & Looking Glass

Multi-node DN42 network portal, live BGP telemetry dashboard, peering guide, and streaming Looking Glass (`BGP Route`, `Ping`, and `MTR` powered by [`Alice39s/xmtr`](https://github.com/Alice39s/xmtr) in `--mode dn42`) for **XYZ1024 DN42** (`AS4242423367`).

- **ASN**: `4242423367`
- **IPv4 Prefix**: `172.20.17.64/27`
- **IPv6 Prefix**: `fdb2:ccc1:c5d1::/48`
- **Contact**: Telegram [`@xyz1024bot`](https://t.me/xyz1024bot)

## Architecture

```text
  Public Internet (HTTPS)          DN42 Network (HTTP direct)
  https://dn42.skyw.dev            http://xyz1024.dn42
                                   http://172.20.17.67
                                   http://[fdb2:ccc1:c5d1:2::1]
            \                              /
             +------------+  +------------+
                          v  v
  +-------------------------------------------------------------------+
  | skyhk (Hong Kong · Ubuntu 26.04 · BIRD 2.18 · Dual-Stack)         |
  |                                                                   |
  |  Caddy v2 (80/443, flush_interval -1 for SSE)                     |
  |     |                                                             |
  |     v reverse_proxy                                               |
  |  dn42-server (127.0.0.1:8080, embedded React SPA + API/SSE proxy) |
  |     |                                      |                      |
  |     | Bearer auth (loopback)               | Bearer auth over     |
  |     v                                      | WireGuard iBGP       |
  |  dn42-agent (127.0.0.1:9367)               |                      |
  |     |                                      |                      |
  |     +--> /run/bird/bird.ctl (Unix)         |                      |
  |     +--> ping / xmtr --mode dn42 (CAP_NET_RAW, DO_NOT_TRACK=1)    |
  |     +--> /var/cache/dn42-agent/xmtr/dn42-ipdb (daily timer)       |
  +--------------------------------------------|----------------------+
                                               |
                                               v
  +-------------------------------------------------------------------+
  | dn42 (San Jose, US · Debian 13 · BIRD 2.17.5 · IPv4 Public)       |
  |                                                                   |
  |  dn42-agent (172.20.17.65:9367 — DN42 WG interface only)          |
  |     +--> /run/bird/bird.ctl (Unix)                                |
  |     +--> ping / xmtr --mode dn42 (CAP_NET_RAW, DO_NOT_TRACK=1)    |
  |     +--> /var/cache/dn42-agent/xmtr/dn42-ipdb (daily timer)       |
  +-------------------------------------------------------------------+
```

### Nodes

| Node ID | Location | Role | Public Stack | WG Endpoint | DN42 IPv4 | DN42 IPv6 | Agent Listen |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `us-sjc` | San Jose, US | Primary | IPv4 | `us.dn42.skyw.dev` | `172.20.17.65` | `fdb2:ccc1:c5d1::1` | `172.20.17.65:9367` |
| `hk` | Hong Kong | Edge | Dual-Stack | `hk.dn42.skyw.dev` | `172.20.17.67` | `fdb2:ccc1:c5d1:2::1` | `127.0.0.1:9367` |

## Repository Layout

```text
.
├── cmd/
│   ├── agent/                  # Node agent entrypoint (dn42-agent)
│   └── server/                 # Portal & API aggregator entrypoint (dn42-server)
├── internal/                   # BIRD2 socket client, security validators, API & embedded UI
├── web/                        # React 19 + Vite + TypeScript + Tailwind v4 + shadcn/ui SPA
├── configs/
│   ├── server.example.yaml     # Reference server config schema
│   ├── agent.example.yaml      # Reference agent config schema (incl. lg.xmtr)
│   └── server.production.yaml  # Production server template for skyhk (placeholder tokens)
├── deploy/
│   ├── caddy/dn42.caddy        # Caddy v2 reverse proxy config (public HTTPS + DN42 HTTP)
│   ├── config/                 # Per-node production agent config templates
│   └── systemd/                # Hardened systemd units (server, agent, xmtr DN42 IPDB timer)
├── scripts/
│   ├── build.ps1               # Build SPA, sync into internal/webui/dist, compile Go binaries
│   ├── deploy.ps1              # Windows PowerShell deploy script (uses Windows OpenSSH)
│   ├── deploy.sh               # Linux/macOS/WSL2 deploy script
│   └── remote-install.sh       # Shared remote installer (atomic swap, health checks, rollback)
└── .github/workflows/ci.yml    # GitHub Actions CI (frontend checks/tests + Go tests + linux/amd64 build)
```

## Local Development (Mock Mode)

No live BIRD daemon, `xmtr` binary, or Linux host is required for local development. `dn42-server --mock` serves realistic in-memory telemetry for both `us-sjc` and `hk` along with simulated streaming `ping` and structured DN42 `MTR` (`xmtr`) results.

### Option 1: Hot-Reload Frontend + Mock Go Server

```bash
# Terminal 1: start Go API server in mock mode on 127.0.0.1:8080
go run ./cmd/server --mock

# Terminal 2: start Vite dev server (proxies /api -> http://127.0.0.1:8080)
pnpm --dir web install
pnpm --dir web dev
```

### Option 2: Single-Binary Local Build

```powershell
# Build web/dist, embed into internal/webui/dist, and compile linux/amd64 + native binaries
pwsh ./scripts/build.ps1 -Native

# Run the single embedded binary in mock mode
./dist/dn42-server.exe --mock
```

### Checks & Tests

```bash
# Frontend
pnpm --dir web typecheck
pnpm --dir web lint
pnpm --dir web test
pnpm --dir web build

# Backend
go vet ./...
go test -race ./...
```

## Configuration

### CLI Flags

- `dn42-server [-config path] [-listen addr] [--mock] [-version]`
- `dn42-agent [-config path] [-listen addr] [-version]`

Release builds (`scripts/build.ps1`, `scripts/deploy.sh`, and GitHub Actions CI) embed the Git version tag/SHA into `main.version` so `-version` reports the exact build revision.

### Config Files & Secret Management

Production templates live in:

- `configs/server.production.yaml` -> `skyhk:/etc/dn42-site/server.yaml`
- `deploy/config/agent-skyhk.yaml` -> `skyhk:/etc/dn42-site/agent.yaml`
- `deploy/config/agent-dn42.yaml` -> `dn42:/etc/dn42-site/agent.yaml`

Never commit real tokens to Git. Generate a distinct strong Bearer token for each node:

```bash
openssl rand -hex 32   # token for us-sjc
openssl rand -hex 32   # token for hk
```

You can either paste the tokens directly into `/etc/dn42-site/*.yaml` (mode `0640`, owner `root:dn42portal`) or keep the YAML files free of secrets and inject tokens via optional systemd `EnvironmentFile` files (mode `0600`, owner `root:dn42portal`):

- `skyhk:/etc/dn42-site/server.env`:
  ```dotenv
  DN42_NODE_US_SJC_TOKEN=<token_us_sjc>
  DN42_NODE_HK_TOKEN=<token_hk>
  ```
- `skyhk:/etc/dn42-site/agent.env`:
  ```dotenv
  DN42_AGENT_TOKEN=<token_hk>
  ```
- `dn42:/etc/dn42-site/agent.env`:
  ```dotenv
  DN42_AGENT_TOKEN=<token_us_sjc>
  ```

Supported environment overrides:

- Server: `DN42_SERVER_CONFIG`, `DN42_SERVER_LISTEN`, `DN42_MOCK`, `DN42_NODE_<NORMALIZED_ID>_TOKEN`
- Agent: `DN42_AGENT_CONFIG`, `DN42_AGENT_LISTEN`, `DN42_AGENT_TOKEN`, `DN42_AGENT_BIRD_SOCKET`, `DN42_AGENT_OWN_ASN`, `DN42_AGENT_NODE_ID`, `DN42_AGENT_XMTR_BIN`, `DN42_AGENT_XMTR_CACHE_DIR`, `DN42_AGENT_XMTR_DN42_DB`

### `xmtr` DN42 MTR, Offline Route Map & IPDB Cache

Each node agent invokes `/usr/local/bin/xmtr --mode dn42 --no-upload --json --progress plain` directly via `exec.CommandContext` (no shell) to produce structured DN42 MTR results with hop ASNs, organizations, PTR hostnames, loss, RTT statistics, MPLS labels, and GeoFeed coordinates:

- **Live progress & parallel MTR**: Looking Glass streams an `xmtr`-style 4-step live progress panel (`Resolve -> Trace -> Lookup -> Result`) and supports running MTR across **All Nodes (Parallel)** simultaneously.
- **Offline DN42 GeoFeed route map**: Both single-node and parallel MTR results render on an offline HTML5 Canvas route map (zero external map tile requests — works inside pure DN42 intranet), enriched directly from the shared local DN42-IPDB cache and per-node origin coordinates (`latitude` / `longitude` in `server.yaml`).
- **Telemetry disabled**: `DO_NOT_TRACK=1` is set both in systemd units and in the `dn42-agent` subprocess environment so `xmtr` never sends GlitchTip usage/error reports.
- **Shared non-root IPDB cache**: Both `dn42-agent.service` and `dn42-xmtr-ipdb.service` run as `dn42portal:dn42portal` with `CacheDirectory=dn42-agent` and `XDG_CACHE_HOME=/var/cache/dn42-agent`, sharing the verified DN42 IPDB bundle at `/var/cache/dn42-agent/xmtr/dn42-ipdb` with zero duplicate downloads.
- **Daily auto-refresh**: `dn42-xmtr-ipdb.timer` runs `dn42-xmtr-ipdb.service` daily (`RandomizedDelaySec=1h`, `Persistent=true`) to refresh the verified DN42 IPDB bundle via `xmtr --mode dn42 --dn42-refresh --no-upload`.

## DNS Records

Configure the following public DNS records (use **DNS-only** / unproxied records so WireGuard UDP works and SSE streams are not buffered by a CDN):

| Record | Type | Target | Purpose |
| :--- | :--- | :--- | :--- |
| `dn42.skyw.dev` | `A` / `AAAA` | `skyhk` public IPv4 & IPv6 | Public HTTPS portal (Caddy auto-TLS) |
| `hk.dn42.skyw.dev` | `A` / `AAAA` | `skyhk` public IPv4 & IPv6 | Hong Kong WireGuard peering endpoint (dual-stack) |
| `us.dn42.skyw.dev` | `A` | `dn42` public IPv4 | San Jose WireGuard peering endpoint (IPv4-only) |

## First-Time Server Bootstrap

### 1. Host Prerequisites (`skyhk` & `dn42`)

Ensure `ping` and `curl` are installed and BIRD's control socket is group-accessible by the `bird` group:

```bash
sudo apt-get update
sudo apt-get install -y iputils-ping curl tar

# Verify BIRD control socket permissions (expected: srw-rw---- root bird or bird bird)
ls -l /run/bird/bird.ctl
```

### 2. Initial Deployment with Config Templates & `xmtr`

Run the deploy script with `-InitConfig -InstallXmtr` (Windows) or `--init-config --install-xmtr` (Linux/macOS/WSL2). This creates the unprivileged `dn42portal` system user (with `SupplementaryGroups=bird`), downloads and SHA256-verifies the official `Alice39s/xmtr` `x86_64-unknown-linux-musl` release binary into `/usr/local/bin/xmtr`, installs binaries and hardened systemd units (`dn42-server`, `dn42-agent`, `dn42-xmtr-ipdb.service`, `dn42-xmtr-ipdb.timer`), refreshes the DN42 IPDB cache immediately, and places config templates in `/etc/dn42-site/`:

```powershell
# Windows (uses C:\Windows\System32\OpenSSH\ssh.exe & scp.exe with 1Password SSH agent)
pwsh ./scripts/deploy.ps1 -InitConfig -InstallXmtr
```

```bash
# Linux / macOS / WSL2
./scripts/deploy.sh --init-config --install-xmtr
```

### 3. Set Real Bearer Tokens & Restart Services

Replace `CHANGE_ME_STRONG_TOKEN_*` in `/etc/dn42-site/*.yaml` (or create `/etc/dn42-site/*.env` as shown above), then restart services:

```bash
# On dn42 (San Jose)
sudo systemctl restart dn42-agent

# On skyhk (Hong Kong)
sudo systemctl restart dn42-agent dn42-server
```

### 4. Configure Caddy on `skyhk`

Copy `deploy/caddy/dn42.caddy` into `/etc/caddy/conf.d/dn42.caddy` (and ensure `/etc/caddy/Caddyfile` includes `import /etc/caddy/conf.d/*.caddy`), or append it directly to `/etc/caddy/Caddyfile`:

```bash
sudo install -d /etc/caddy/conf.d
sudo cp deploy/caddy/dn42.caddy /etc/caddy/conf.d/dn42.caddy
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

### 5. Verify Endpoints & IPDB Timer

```bash
# Public HTTPS
curl -fsS https://dn42.skyw.dev/healthz
curl -fsS https://dn42.skyw.dev/api/v1/info

# DN42 internal HTTP (from inside DN42)
curl -fsS http://xyz1024.dn42/healthz
curl -fsS http://172.20.17.67/healthz
curl -fsS http://[fdb2:ccc1:c5d1:2::1]/healthz

# On each node: check xmtr version, timer, and DN42 IPDB cache
DO_NOT_TRACK=1 /usr/local/bin/xmtr --version
systemctl list-timers dn42-xmtr-ipdb.timer
ls -la /var/cache/dn42-agent/xmtr/dn42-ipdb
```

## Routine Deployment

After initial bootstrap, deploy updates with a single command. Routine runs build version-stamped `linux/amd64` binaries, upload the shared `scripts/remote-install.sh` installer, back up existing `/usr/local/bin/dn42-{agent,server}` binaries to `.prev` before performing atomic swaps, reload and restart hardened systemd units, verify `/healthz`, and **never overwrite** existing `/etc/dn42-site/*.yaml` files (newly initialized templates are installed with mode `0640`, owner `root:dn42portal`).

If a service fails to restart or fails its `/healthz` check, `scripts/remote-install.sh` automatically restores the `.prev` binary, restarts the previous service version, logs the rollback status, and exits with a non-zero status code. Pass `-InstallXmtr` / `--install-xmtr` whenever you want to upgrade `xmtr` to the latest (or pinned) release.

```powershell
# Windows (PowerShell)
pwsh ./scripts/deploy.ps1                                   # Build & deploy to both dn42 and skyhk
pwsh ./scripts/deploy.ps1 -Target skyhk                     # Deploy only to skyhk
pwsh ./scripts/deploy.ps1 -Target dn42                      # Deploy only to dn42
pwsh ./scripts/deploy.ps1 -SkipBuild                        # Re-deploy existing dist/ binaries
pwsh ./scripts/deploy.ps1 -SkipBuild -InstallXmtr           # Upgrade xmtr to latest & refresh IPDB
pwsh ./scripts/deploy.ps1 -InstallXmtr -XmtrVersion v0.4.4  # Pin a specific xmtr release tag
```

```bash
# Linux / macOS / WSL2
./scripts/deploy.sh                                         # Build & deploy to both dn42 and skyhk
./scripts/deploy.sh --target skyhk                          # Deploy only to skyhk
./scripts/deploy.sh --target dn42                           # Deploy only to dn42
./scripts/deploy.sh --skip-build                            # Re-deploy existing dist/ binaries
./scripts/deploy.sh --skip-build --install-xmtr             # Upgrade xmtr to latest & refresh IPDB
./scripts/deploy.sh --install-xmtr --xmtr-version v0.4.4    # Pin a specific xmtr release tag
```
