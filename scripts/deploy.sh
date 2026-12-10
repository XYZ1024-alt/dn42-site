#!/usr/bin/env bash
set -euo pipefail

# Deploy XYZ1024 DN42 binaries, systemd units, and optional xmtr runtime to skyhk and/or dn42
# via the shared scripts/remote-install.sh installer (with .prev backup and automatic rollback).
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

resolve_build_version() {
    local ver=""
    if command -v git >/dev/null 2>&1; then
        ver="$(git -C "$REPO_ROOT" describe --tags --always --dirty 2>/dev/null || true)"
    fi
    if [ -z "$ver" ]; then
        ver="dev"
    fi
    printf '%s' "$ver"
}

build_all() {
    local web_dir="${REPO_ROOT}/web"
    local embed_dir="${REPO_ROOT}/internal/webui/dist"
    local dist_dir="${REPO_ROOT}/dist"

    command -v pnpm >/dev/null 2>&1 || { echo "pnpm not found in PATH" >&2; exit 1; }
    command -v go >/dev/null 2>&1 || { echo "go not found in PATH" >&2; exit 1; }

    # Resolve build version before syncing frontend artifacts into tracked internal/webui/dist/
    local version
    version="$(resolve_build_version)"
    local ldflags="-s -w -X main.version=${version}"
    echo "==> Using build version: ${version}"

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
        CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="$ldflags" -o "${dist_dir}/dn42-server-linux-amd64" ./cmd/server
        echo "==> Cross-compiling dn42-agent (linux/amd64)"
        CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="$ldflags" -o "${dist_dir}/dn42-agent-linux-amd64" ./cmd/agent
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

    local remote_script="${SCRIPT_DIR}/remote-install.sh"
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

    require_file "$remote_script"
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
    if ! printf '%s' "$stage_dir" | grep -Eq '^/tmp/dn42-deploy\.[A-Za-z0-9]+$'; then
        echo "Failed to create valid remote staging directory on ${host} (got: '${stage_dir}')" >&2
        exit 1
    fi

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

    local upload_script="$remote_script"
    local tmp_script=""
    if grep -q $'\r' "$remote_script" 2>/dev/null; then
        tmp_script="$(mktemp)"
        tr -d '\r' < "$remote_script" > "$tmp_script"
        upload_script="$tmp_script"
    fi
    if ! upload_file "$upload_script" "${host}:${stage_dir}/remote-install.sh"; then
        if [ -n "$tmp_script" ]; then
            rm -f -- "$tmp_script"
        fi
        return 1
    fi
    if [ -n "$tmp_script" ]; then
        rm -f -- "$tmp_script"
    fi

    "$SSH_BIN" -T "$host" "bash '${stage_dir}/remote-install.sh' '${stage_dir}' '${role}' '${INIT_CONFIG}' '${INSTALL_XMTR}' '${XMTR_VERSION}'"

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
