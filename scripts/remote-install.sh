#!/usr/bin/env bash
set -euo pipefail

# Shared remote installation script invoked by scripts/deploy.ps1 and scripts/deploy.sh.
# Handles atomic binary swaps, backup/automatic rollback on health check failure,
# least-privilege config initialization, hardened systemd units, and optional xmtr setup.

if [ "$#" -lt 5 ]; then
    echo "Usage: $0 <stage_dir> <role> <init_config> <install_xmtr> <xmtr_version>" >&2
    exit 1
fi

STAGE_DIR="$1"
ROLE="$2"
INIT_CONFIG="$3"
INSTALL_XMTR="$4"
XMTR_VERSION="$5"

case "$STAGE_DIR" in
    /tmp/dn42-deploy.*) ;;
    *)
        echo "[error] Invalid staging directory: '$STAGE_DIR'" >&2
        exit 1
        ;;
esac

case "$ROLE" in
    skyhk|dn42) ;;
    *)
        echo "[error] Invalid role: '$ROLE' (expected 'skyhk' or 'dn42')" >&2
        exit 1
        ;;
esac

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

backup_binary() {
    local bin_path="$1"
    if [ -f "$bin_path" ]; then
        $SUDO cp -a "$bin_path" "${bin_path}.prev"
        echo "[backup] Saved previous ${bin_path} -> ${bin_path}.prev"
        return 0
    fi
    return 1
}

restart_and_verify() {
    local name="$1"
    local health_url="$2"

    $SUDO systemctl enable "${name}.service" >/dev/null
    if ! $SUDO systemctl restart "${name}.service"; then
        echo "[error] Failed to restart ${name}.service" >&2
        $SUDO journalctl -u "$name" -n 30 --no-pager >&2 || true
        return 1
    fi
    check_health "$name" "$health_url"
}

rollback_service() {
    local name="$1"
    local bin_path="$2"
    local has_prev="$3"
    local health_url="$4"

    if [ "$has_prev" -eq 1 ] && [ -f "${bin_path}.prev" ]; then
        echo "[rollback] Deployment verification failed for ${name}; restoring ${bin_path} from ${bin_path}.prev" >&2
        $SUDO mv -f "${bin_path}.prev" "$bin_path"
        if $SUDO systemctl restart "${name}.service"; then
            if check_health "$name" "$health_url"; then
                echo "[rollback] Restored ${name} to previous binary and passed health check (${health_url})" >&2
            else
                echo "[rollback] Warning: ${name} restarted after rollback, but health check still failed (${health_url})" >&2
            fi
        else
            echo "[rollback] Warning: failed to restart ${name}.service after restoring ${bin_path}" >&2
        fi
    else
        echo "[rollback] No previous binary backup (${bin_path}.prev) available for ${name}; cannot roll back" >&2
    fi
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
    $SUDO install -m 0640 -o root -g dn42portal "$src" "$dst"
    echo "[config] Installed template to $dst (0640 root:dn42portal) — edit placeholder tokens before production use!"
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

# Ensure service user and config directory exist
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

# Back up previous binaries (if present) and perform atomic swaps
AGENT_HAS_PREV=0
if backup_binary /usr/local/bin/dn42-agent; then
    AGENT_HAS_PREV=1
fi
$SUDO install -m 0755 -o root -g root "$STAGE_DIR/dn42-agent" /usr/local/bin/dn42-agent.new
$SUDO mv -f /usr/local/bin/dn42-agent.new /usr/local/bin/dn42-agent
$SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-agent.service" /etc/systemd/system/dn42-agent.service
$SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-xmtr-ipdb.service" /etc/systemd/system/dn42-xmtr-ipdb.service
$SUDO install -m 0644 -o root -g root "$STAGE_DIR/dn42-xmtr-ipdb.timer" /etc/systemd/system/dn42-xmtr-ipdb.timer
install_config_if_requested "$STAGE_DIR/agent.yaml" /etc/dn42-site/agent.yaml

SERVER_HAS_PREV=0
if [ "$ROLE" = "skyhk" ]; then
    if backup_binary /usr/local/bin/dn42-server; then
        SERVER_HAS_PREV=1
    fi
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
    echo "[warn] /usr/local/bin/xmtr not found. Re-run with -InstallXmtr / --install-xmtr to install xmtr and enable daily DN42 IPDB refreshes."
fi

missing_cfg=0
if [ ! -f /etc/dn42-site/agent.yaml ]; then
    echo "[error] Missing /etc/dn42-site/agent.yaml. Re-run with -InitConfig / --init-config or create it manually." >&2
    missing_cfg=1
fi
if [ "$ROLE" = "skyhk" ] && [ ! -f /etc/dn42-site/server.yaml ]; then
    echo "[error] Missing /etc/dn42-site/server.yaml. Re-run with -InitConfig / --init-config or create it manually." >&2
    missing_cfg=1
fi
if [ "$missing_cfg" -ne 0 ]; then
    exit 1
fi

AGENT_HEALTH_URL="http://172.20.17.65:9367/healthz"
if [ "$ROLE" = "skyhk" ]; then
    AGENT_HEALTH_URL="http://127.0.0.1:9367/healthz"
fi

if ! restart_and_verify dn42-agent "$AGENT_HEALTH_URL"; then
    if [ "$ROLE" = "skyhk" ] && [ "$SERVER_HAS_PREV" -eq 1 ] && [ -f /usr/local/bin/dn42-server.prev ]; then
        echo "[rollback] Restoring unstarted /usr/local/bin/dn42-server from /usr/local/bin/dn42-server.prev" >&2
        $SUDO mv -f /usr/local/bin/dn42-server.prev /usr/local/bin/dn42-server
    fi
    rollback_service dn42-agent /usr/local/bin/dn42-agent "$AGENT_HAS_PREV" "$AGENT_HEALTH_URL"
    exit 1
fi

if [ "$ROLE" = "skyhk" ]; then
    if ! restart_and_verify dn42-server "http://127.0.0.1:8080/healthz"; then
        rollback_service dn42-server /usr/local/bin/dn42-server "$SERVER_HAS_PREV" "http://127.0.0.1:8080/healthz"
        exit 1
    fi
fi

if $SUDO grep -q 'CHANGE_ME' /etc/dn42-site/*.yaml 2>/dev/null; then
    echo "[warn] Placeholder token (CHANGE_ME) detected in /etc/dn42-site/*.yaml. Generate secrets with 'openssl rand -hex 32' and restart services."
fi
