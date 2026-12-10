#!/usr/bin/env bash
set -euo pipefail

# Deploy XYZ1024 DN42 binaries, systemd units, and optional xmtr runtime to skyhk and/or dn42.
# Works on Linux, macOS, and WSL2 (auto-detects Windows OpenSSH under WSL2 for 1Password agent support).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

TARGET="all"
SKIP_BUILD=0
INIT_CONFIG=0
INSTALL_XMTR=0
XMTR_VERSION="latest"
SKYHK_HOST="skyhk"
DN42_HOST="dn42"

usage() {
    cat <<'EOF'
Usage: scripts/deploy.sh [options]

Options:
  --target <all|skyhk|dn42>   Deployment target (default: all)
  --skip-build                Skip frontend + Go build and deploy existing dist/ binaries
  --init-config               Upload config templates to /etc/dn42-site/*.yaml (backs up existing files)
  --install-xmtr              Download, SHA256-verify, and install Alice39s/xmtr to /usr/local/bin/xmtr
                              and trigger an immediate DN42 IPDB cache refresh
  --xmtr-version <tag|latest> Release tag of Alice39s/xmtr to install (default: latest, e.g. v0.4.4)
  --skyhk-host <host>         SSH host alias or user@host for Hong Kong node (default: skyhk)
  --dn42-host <host>          SSH host alias or user@host for San Jose node (default: dn42)
  -h, --help                  Show this help message

Environment overrides:
  SSH_BIN                     Override ssh executable (auto-uses Windows ssh.exe on WSL2 if present)
  SCP_BIN                     Override scp executable (auto-uses Windows scp.exe on WSL2 if present)
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --target)
            TARGET="${2:-}"
            shift 2
            ;;
        --skip-build)
            SKIP_BUILD=1
            shift
            ;;
        --init-config)
            INIT_CONFIG=1
            shift
            ;;
        --install-xmtr)
            INSTALL_XMTR=1
            shift
            ;;
        --xmtr-version)
            XMTR_VERSION="${2:-}"
            shift 2
            ;;
        --skyhk-host)
            SKYHK_HOST="${2:-}"
            shift 2
            ;;
        --dn42-host)
            DN42_HOST="${2:-}"
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

case "$TARGET" in
    all|skyhk|dn42) ;;
    *)
        echo "Invalid --target value: '$TARGET' (expected: all, skyhk, or dn42)" >&2
        exit 1
        ;;
esac

if [ "$XMTR_VERSION" != "latest" ] && ! printf '%s' "$XMTR_VERSION" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z]+)*$'; then
    echo "Invalid --xmtr-version value: '$XMTR_VERSION' (expected 'latest' or a semver tag like 'v0.4.4')" >&2
    exit 1
fi

# Select SSH/SCP binaries (prefer Windows OpenSSH on WSL2 so 1Password SSH agent works)
USE_WIN_SSH=0
if [ -z "${SSH_BIN:-}" ]; then
    if grep -qi microsoft /proc/version 2>/dev/null && [ -x /mnt/c/Windows/System32/OpenSSH/ssh.exe ]; then
        SSH_BIN="/mnt/c/Windows/System32/OpenSSH/ssh.exe"
        SCP_BIN="${SCP_BIN:-/mnt/c/Windows/System32/OpenSSH/scp.exe}"
        USE_WIN_SSH=1
    else
        SSH_BIN="ssh"
        SCP_BIN="${SCP_BIN:-scp}"
    fi
else
    SCP_BIN="${SCP_BIN:-scp}"
    case "$SCP_BIN" in
        *.exe) USE_WIN_SSH=1 ;;
    esac
fi

local_path_for_scp() {
    local p="$1"
    if [ "$USE_WIN_SSH" -eq 1 ] && command -v wslpath >/dev/null 2>&1; then
        wslpath -w "$p"
    else
        printf '%s' "$p"
    fi
}

build_all() {
    local web_dir="${REPO_ROOT}/web"
    local embed_dir="${REPO_ROOT}/internal/webui/dist"
    local dist_dir="${REPO_ROOT}/dist"

    command -v pnpm >/dev/null 2>&1 || { echo "pnpm not found in PATH" >&2; exit 1; }
    command -v go >/dev/null 2>&1 || { echo "go not found in PATH" >&2; exit 1; }

    if [ ! -d "${web_dir}/node_modules" ]; then
        echo "==> Installing frontend dependencies"
        if [ -f "${web_dir}/pnpm-lock.yaml" ]; then
            pnpm --dir "$web_dir" install --frozen-lockfile
        else
            pnpm --dir "$web_dir" install
        fi
    fi

    echo "==> Building frontend (web/dist)"
    pnpm --dir "$web_dir" build

    if [ ! -f "${web_dir}/dist/index.html" ]; then
        echo "Frontend build did not produce ${web_dir}/dist/index.html" >&2
        exit 1
    fi

    echo "==> Syncing web/dist -> internal/webui/dist"
    mkdir -p "$embed_dir"
    find "$embed_dir" -mindepth 1 -maxdepth 1 ! -name '.gitkeep' -exec rm -rf {} +
    cp -R "${web_dir}/dist/." "$embed_dir/"

    mkdir -p "$dist_dir"
    echo "==> Cross-compiling dn42-server (linux/amd64)"
    (
        cd "$REPO_ROOT"
        CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "${dist_dir}/dn42-server-linux-amd64" ./cmd/server
        echo "==> Cross-compiling dn42-agent (linux/amd64)"
        CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "${dist_dir}/dn42-agent-linux-amd64" ./cmd/agent
    )
}

require_file() {
    if [ ! -f "$1" ]; then
        echo "Required local file not found: $1" >&2
        exit 1
    fi
}

upload_file() {
    local src="$1"
    local dst="$2"
    "$SCP_BIN" -q "$(local_path_for_scp "$src")" "$dst"
}

deploy_node() {
    local role="$1"
    local host="$2"

    local server_bin="${REPO_ROOT}/dist/dn42-server-linux-amd64"
    local agent_bin="${REPO_ROOT}/dist/dn42-agent-linux-amd64"
    local server_unit="${REPO_ROOT}/deploy/systemd/dn42-server.service"
    local agent_unit="${REPO_ROOT}/deploy/systemd/dn42-agent.service"
    local ipdb_service_unit="${REPO_ROOT}/deploy/systemd/dn42-xmtr-ipdb.service"
    local ipdb_timer_unit="${REPO_ROOT}/deploy/systemd/dn42-xmtr-ipdb.timer"
    local server_cfg="${REPO_ROOT}/configs/server.production.yaml"
    local agent_cfg="${REPO_ROOT}/deploy/config/agent-${role}.yaml"

    echo ""
    echo "==> Deploying [${role}] to ${host}"

    require_file "$agent_bin"
    require_file "$agent_unit"
    require_file "$ipdb_service_unit"
    require_file "$ipdb_timer_unit"
    if [ "$role" = "skyhk" ]; then
        require_file "$server_bin"
        require_file "$server_unit"
        if [ "$INIT_CONFIG" -eq 1 ]; then
            require_file "$server_cfg"
            require_file "$agent_cfg"
        fi
    elif [ "$INIT_CONFIG" -eq 1 ]; then
        require_file "$agent_cfg"
    fi

    local stage_dir
    stage_dir="$("$SSH_BIN" -T "$host" 'mktemp -d /tmp/dn42-deploy.XXXXXX' | tail -n 1 | tr -d '\r\n')"
    case "$stage_dir" in
        /tmp/dn42-deploy.*) ;;
        *)
            echo "Failed to create valid remote staging directory on ${host} (got: '${stage_dir}')" >&2
            exit 1
            ;;
    esac

    echo "    Uploading artifacts to ${host}:${stage_dir}"
    upload_file "$agent_bin" "${host}:${stage_dir}/dn42-agent"
    upload_file "$agent_unit" "${host}:${stage_dir}/dn42-agent.service"
    upload_file "$ipdb_service_unit" "${host}:${stage_dir}/dn42-xmtr-ipdb.service"
    upload_file "$ipdb_timer_unit" "${host}:${stage_dir}/dn42-xmtr-ipdb.timer"

    if [ "$role" = "skyhk" ]; then
        upload_file "$server_bin" "${host}:${stage_dir}/dn42-server"
        upload_file "$server_unit" "${host}:${stage_dir}/dn42-server.service"
        if [ "$INIT_CONFIG" -eq 1 ]; then
            upload_file "$server_cfg" "${host}:${stage_dir}/server.yaml"
            upload_file "$agent_cfg" "${host}:${stage_dir}/agent.yaml"
        fi
    elif [ "$INIT_CONFIG" -eq 1 ]; then
        upload_file "$agent_cfg" "${host}:${stage_dir}/agent.yaml"
    fi

    "$SSH_BIN" -T "$host" "bash -s -- '${stage_dir}' '${role}' '${INIT_CONFIG}' '${INSTALL_XMTR}' '${XMTR_VERSION}'" <<'REMOTE_EOF'
set -euo pipefail

STAGE_DIR="$1"
ROLE="$2"
INIT_CONFIG="$3"
INSTALL_XMTR="$4"
XMTR_VERSION="$5"

cleanup() {
    case "$STAGE_DIR" in
        /tmp/dn42-deploy.*)
            rm -rf -- "$STAGE_DIR"
            ;;
    esac
}
trap cleanup EXIT

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
    SUDO="sudo"
fi

check_health() {
    local name="$1"
    local url="$2"
    local attempts=15
    local i=1
    while [ "$i" -le "$attempts" ]; do
        if command -v curl >/dev/null 2>&1; then
            if curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
                echo "[ok] $name healthy ($url)"
                return 0
            fi
        elif command -v wget >/dev/null 2>&1; then
            if wget -qO- --timeout=2 "$url" >/dev/null 2>&1; then
                echo "[ok] $name healthy ($url)"
                return 0
            fi
        else
            echo "[warn] Neither curl nor wget found; skipping HTTP health check for $url"
            return 0
        fi
        sleep 1
        i=$((i + 1))
    done

    echo "[error] $name health check failed ($url) after ${attempts}s" >&2
    $SUDO journalctl -u "$name" -n 30 --no-pager >&2 || true
    return 1
}

install_config_if_requested() {
    local src="$1"
    local dst="$2"
    if [ "$INIT_CONFIG" != "1" ]; then
        return 0
    fi
    if [ -f "$dst" ]; then
        local backup="${dst}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
        $SUDO cp -a "$dst" "$backup"
        echo "[backup] Existing $dst saved to $backup"
    fi
    $SUDO install -m 0600 -o dn42portal -g dn42portal "$src" "$dst"
    echo "[config] Installed template to $dst — edit placeholder tokens before production use!"
}

install_xmtr_release() {
    local arch
    arch="$(uname -m)"
    if [ "$arch" != "x86_64" ]; then
        echo "[error] Unsupported host architecture '$arch' (expected x86_64 for xmtr-x86_64-unknown-linux-musl)." >&2
        return 1
    fi

    for tool in curl tar sha256sum awk; do
        if ! command -v "$tool" >/dev/null 2>&1; then
            echo "[error] Required tool '$tool' not found on host; cannot install xmtr." >&2
            return 1
        fi
    done

    local tag="$XMTR_VERSION"
    if [ "$tag" = "latest" ]; then
        local effective_url
        effective_url="$(curl -fsSL -o /dev/null -w '%{url_effective}' 'https://github.com/Alice39s/xmtr/releases/latest')"
        tag="${effective_url##*/}"
    else
        case "$tag" in
            v*) ;;
            *) tag="v${tag}" ;;
        esac
    fi

    if [ -z "$tag" ] || [ "$tag" = "latest" ]; then
        echo "[error] Failed to resolve Alice39s/xmtr release tag." >&2
        return 1
    fi

    local asset="xmtr-x86_64-unknown-linux-musl.tar.gz"
    local base_url="https://github.com/Alice39s/xmtr/releases/download/${tag}"
    local xmtr_dir="$STAGE_DIR/xmtr"
    mkdir -p "$xmtr_dir"

    echo "[xmtr] Downloading Alice39s/xmtr ${tag} (${asset}) and SHA256SUMS"
    curl -fsSL -o "${xmtr_dir}/${asset}" "${base_url}/${asset}"
    curl -fsSL -o "${xmtr_dir}/SHA256SUMS" "${base_url}/SHA256SUMS"

    (
        cd "$xmtr_dir"
        local expected
        expected="$(awk -v f="$asset" '$2 == f || $2 == ("*" f) { print $1 "  " f; exit }' SHA256SUMS)"
        if [ -z "$expected" ]; then
            echo "[error] ${asset} checksum entry missing in SHA256SUMS for ${tag}" >&2
            exit 1
        fi
        printf '%s\n' "$expected" | sha256sum -c -
    )

    tar -xzf "${xmtr_dir}/${asset}" -C "$xmtr_dir" ./xmtr
    $SUDO install -m 0755 -o root -g root "${xmtr_dir}/xmtr" /usr/local/bin/xmtr.new
    $SUDO mv -f /usr/local/bin/xmtr.new /usr/local/bin/xmtr
    echo "[ok] Installed /usr/local/bin/xmtr ($(DO_NOT_TRACK=1 /usr/local/bin/xmtr --version 2>/dev/null || printf '%s' "$tag"))"
}

if ! id -u dn42portal >/dev/null 2>&1; then
    $SUDO useradd --system --no-create-home --shell /usr/sbin/nologin dn42portal
    echo "[init] Created system user dn42portal"
fi
if getent group bird >/dev/null 2>&1; then
    $SUDO usermod -aG bird dn42portal || true
fi
$SUDO install -d -m 0750 -o root -g dn42portal /etc/dn42-site

if [ "$INSTALL_XMTR" = "1" ]; then
    install_xmtr_release
fi

$SUDO install -m 0755 -o root -g root "$STAGE_DIR/dn42-agent" /usr/local/bin/dn42-agent.new
$SUDO mv -f /usr/local/bin/dn42-agent.new /usr/local/bin/dn42-agent
$SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-agent.service" /etc/systemd/system/dn42-agent.service
$SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-xmtr-ipdb.service" /etc/systemd/system/dn42-xmtr-ipdb.service
$SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-xmtr-ipdb.timer" /etc/systemd/system/dn42-xmtr-ipdb.timer
install_config_if_requested "$STAGE_DIR/agent.yaml" /etc/dn42-site/agent.yaml

if [ "$ROLE" = "skyhk" ]; then
    $SUDO install -m 0755 -o root -g root "$STAGE_DIR/dn42-server" /usr/local/bin/dn42-server.new
    $SUDO mv -f /usr/local/bin/dn42-server.new /usr/local/bin/dn42-server
    $SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-server.service" /etc/systemd/system/dn42-server.service
    install_config_if_requested "$STAGE_DIR/server.yaml" /etc/dn42-site/server.yaml
fi

$SUDO systemctl daemon-reload

if [ -x /usr/local/bin/xmtr ]; then
    $SUDO systemctl enable --now dn42-xmtr-ipdb.timer >/dev/null
    if [ "$INSTALL_XMTR" = "1" ] || [ ! -d /var/cache/dn42-agent/xmtr/dn42-ipdb ]; then
        echo "[xmtr] Refreshing DN42 IPDB cache via dn42-xmtr-ipdb.service..."
        $SUDO systemctl start dn42-xmtr-ipdb.service
        echo "[ok] DN42 IPDB cache refreshed under /var/cache/dn42-agent/xmtr/dn42-ipdb"
    fi
else
    echo "[warn] /usr/local/bin/xmtr not found. Re-run with --install-xmtr (or -InstallXmtr) to install xmtr and enable daily DN42 IPDB refreshes."
fi

missing_cfg=0
if [ ! -f /etc/dn42-site/agent.yaml ]; then
    echo "[error] Missing /etc/dn42-site/agent.yaml. Re-run with --init-config or create it manually." >&2
    missing_cfg=1
fi
if [ "$ROLE" = "skyhk" ] && [ ! -f /etc/dn42-site/server.yaml ]; then
    echo "[error] Missing /etc/dn42-site/server.yaml. Re-run with --init-config or create it manually." >&2
    missing_cfg=1
fi
if [ "$missing_cfg" -ne 0 ]; then
    exit 1
fi

$SUDO systemctl enable dn42-agent.service >/dev/null
$SUDO systemctl restart dn42-agent.service

if [ "$ROLE" = "skyhk" ]; then
    check_health dn42-agent "http://127.0.0.1:9367/healthz"
    $SUDO systemctl enable dn42-server.service >/dev/null
    $SUDO systemctl restart dn42-server.service
    check_health dn42-server "http://127.0.0.1:8080/healthz"
else
    check_health dn42-agent "http://172.20.17.65:9367/healthz"
fi

if $SUDO grep -q 'CHANGE_ME' /etc/dn42-site/*.yaml 2>/dev/null; then
    echo "[warn] Placeholder token (CHANGE_ME) detected in /etc/dn42-site/*.yaml. Generate secrets with 'openssl rand -hex 32' and restart services."
fi
REMOTE_EOF

    echo "==> [${role}] deployment finished cleanly."
}

if [ "$SKIP_BUILD" -eq 0 ]; then
    build_all
fi

if [ "$TARGET" = "all" ] || [ "$TARGET" = "dn42" ]; then
    deploy_node "dn42" "$DN42_HOST"
fi

if [ "$TARGET" = "all" ] || [ "$TARGET" = "skyhk" ]; then
    deploy_node "skyhk" "$SKYHK_HOST"
fi
