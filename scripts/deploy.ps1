#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Deploy XYZ1024 DN42 binaries, systemd units, and optional xmtr runtime to skyhk and/or dn42 via Windows OpenSSH.

.DESCRIPTION
    Builds linux/amd64 binaries (unless -SkipBuild), uploads binaries and hardened systemd units
    (including dn42-xmtr-ipdb.{service,timer}) via Windows OpenSSH (compatible with 1Password SSH agent),
    atomically swaps binaries in /usr/local/bin, reloads & restarts systemd services, and runs /healthz checks.

    Existing /etc/dn42-site/*.yaml files are NEVER touched unless -InitConfig is explicitly set
    (and even then, existing files are backed up with a UTC timestamp before writing templates).

.PARAMETER Target
    Deployment target: 'all' (default), 'skyhk', or 'dn42'.

.PARAMETER SkipBuild
    Skip running scripts/build.ps1 and use existing binaries in dist/.

.PARAMETER InitConfig
    Upload config templates into /etc/dn42-site/*.yaml (backing up any existing files first).

.PARAMETER InstallXmtr
    Download, SHA256-verify, and install Alice39s/xmtr (x86_64-unknown-linux-musl) to /usr/local/bin/xmtr,
    enable dn42-xmtr-ipdb.timer, and run an immediate DN42 IPDB cache refresh.

.PARAMETER XmtrVersion
    Release tag of Alice39s/xmtr to install when -InstallXmtr is set (default: 'latest', e.g. 'v0.4.4').

.PARAMETER SkyhkHost
    SSH host alias or user@host for the Hong Kong server (default: 'skyhk').

.PARAMETER Dn42Host
    SSH host alias or user@host for the San Jose server (default: 'dn42').
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'skyhk', 'dn42')]
    [string]$Target = 'all',

    [switch]$SkipBuild,

    [switch]$InitConfig,

    [switch]$InstallXmtr,

    [string]$XmtrVersion = 'latest',

    [string]$SkyhkHost = 'skyhk',

    [string]$Dn42Host = 'dn42'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$SshExe = 'C:\Windows\System32\OpenSSH\ssh.exe'
$ScpExe = 'C:\Windows\System32\OpenSSH\scp.exe'

foreach ($ToolPath in @($SshExe, $ScpExe)) {
    if (-not (Test-Path -LiteralPath $ToolPath)) {
        throw "Windows OpenSSH binary not found at $ToolPath"
    }
}

if ($XmtrVersion -ne 'latest' -and $XmtrVersion -notmatch '^v?[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z]+)*$') {
    throw "Invalid -XmtrVersion '$XmtrVersion' (expected 'latest' or a semver tag like 'v0.4.4')."
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $RepoRoot 'dist'
$ServerBin = Join-Path $DistDir 'dn42-server-linux-amd64'
$AgentBin = Join-Path $DistDir 'dn42-agent-linux-amd64'
$ServerUnit = Join-Path $RepoRoot 'deploy' 'systemd' 'dn42-server.service'
$AgentUnit = Join-Path $RepoRoot 'deploy' 'systemd' 'dn42-agent.service'
$IpdbServiceUnit = Join-Path $RepoRoot 'deploy' 'systemd' 'dn42-xmtr-ipdb.service'
$IpdbTimerUnit = Join-Path $RepoRoot 'deploy' 'systemd' 'dn42-xmtr-ipdb.timer'
$ServerCfgTemplate = Join-Path $RepoRoot 'configs' 'server.production.yaml'
$SkyhkAgentCfgTemplate = Join-Path $RepoRoot 'deploy' 'config' 'agent-skyhk.yaml'
$Dn42AgentCfgTemplate = Join-Path $RepoRoot 'deploy' 'config' 'agent-dn42.yaml'

if (-not $SkipBuild) {
    & (Join-Path $PSScriptRoot 'build.ps1')
    if ($LASTEXITCODE -ne 0) {
        throw "scripts/build.ps1 failed with exit code $LASTEXITCODE"
    }
}

function Assert-LocalFilesExist {
    param([string[]]$Paths)
    foreach ($Path in $Paths) {
        if (-not (Test-Path -LiteralPath $Path)) {
            throw "Required local file not found: $Path"
        }
    }
}

function Invoke-ScpUpload {
    param(
        [Parameter(Mandatory)][string]$LocalPath,
        [Parameter(Mandatory)][string]$RemoteDest
    )
    & $ScpExe -q $LocalPath $RemoteDest
    if ($LASTEXITCODE -ne 0) {
        throw "scp failed ($LASTEXITCODE): $LocalPath -> $RemoteDest"
    }
}

function Invoke-RemoteInstallScript {
    param(
        [Parameter(Mandatory)][string]$HostAlias,
        [Parameter(Mandatory)][string]$StageDir,
        [Parameter(Mandatory)][string]$Script,
        [string[]]$Arguments = @()
    )

    $TmpScript = Join-Path ([System.IO.Path]::GetTempPath()) ("dn42-install-" + [System.Guid]::NewGuid().ToString('N') + '.sh')
    try {
        $Normalized = ($Script -replace "`r`n", "`n").TrimEnd("`n") + "`n"
        [System.IO.File]::WriteAllText($TmpScript, $Normalized, [System.Text.UTF8Encoding]::new($false))
        Invoke-ScpUpload -LocalPath $TmpScript -RemoteDest "${HostAlias}:${StageDir}/install.sh"
    }
    finally {
        Remove-Item -LiteralPath $TmpScript -Force -ErrorAction SilentlyContinue
    }

    $QuotedArgs = ($Arguments | ForEach-Object { "'" + ($_ -replace "'", "'""'""'") + "'" }) -join ' '
    $RemoteCmd = "bash '${StageDir}/install.sh' $QuotedArgs"
    & $SshExe -T $HostAlias $RemoteCmd
    if ($LASTEXITCODE -ne 0) {
        throw "Remote install failed on $HostAlias with exit code $LASTEXITCODE"
    }
}

$RemoteInstallScript = @'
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

# Atomic binary swap for dn42-agent and install xmtr IPDB timer units (deployed on both skyhk and dn42)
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
    echo "[warn] /usr/local/bin/xmtr not found. Re-run with -InstallXmtr (or --install-xmtr) to install xmtr and enable daily DN42 IPDB refreshes."
fi

missing_cfg=0
if [ ! -f /etc/dn42-site/agent.yaml ]; then
    echo "[error] Missing /etc/dn42-site/agent.yaml. Re-run with -InitConfig or create it manually." >&2
    missing_cfg=1
fi
if [ "$ROLE" = "skyhk" ] && [ ! -f /etc/dn42-site/server.yaml ]; then
    echo "[error] Missing /etc/dn42-site/server.yaml. Re-run with -InitConfig or create it manually." >&2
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
'@

function Deploy-Node {
    param(
        [Parameter(Mandatory)][ValidateSet('skyhk', 'dn42')][string]$Role,
        [Parameter(Mandatory)][string]$HostAlias
    )

    Write-Host ""
    Write-Host "==> Deploying [$Role] to $HostAlias" -ForegroundColor Cyan

    $RequiredFiles = [System.Collections.Generic.List[string]]::new()
    $RequiredFiles.Add($AgentBin)
    $RequiredFiles.Add($AgentUnit)
    $RequiredFiles.Add($IpdbServiceUnit)
    $RequiredFiles.Add($IpdbTimerUnit)
    if ($Role -eq 'skyhk') {
        $RequiredFiles.Add($ServerBin)
        $RequiredFiles.Add($ServerUnit)
        if ($InitConfig) {
            $RequiredFiles.Add($ServerCfgTemplate)
            $RequiredFiles.Add($SkyhkAgentCfgTemplate)
        }
    }
    elseif ($InitConfig) {
        $RequiredFiles.Add($Dn42AgentCfgTemplate)
    }
    Assert-LocalFilesExist -Paths $RequiredFiles

    $StageDir = ((& $SshExe -T $HostAlias 'mktemp -d /tmp/dn42-deploy.XXXXXX') | Select-Object -Last 1).Trim()
    if ($LASTEXITCODE -ne 0 -or $StageDir -notmatch '^/tmp/dn42-deploy\.[A-Za-z0-9]+$') {
        throw "Failed to create valid remote staging directory on ${HostAlias} (got: '$StageDir')"
    }

    Write-Host "    Uploading artifacts to ${HostAlias}:${StageDir}"
    Invoke-ScpUpload -LocalPath $AgentBin -RemoteDest "${HostAlias}:${StageDir}/dn42-agent"
    Invoke-ScpUpload -LocalPath $AgentUnit -RemoteDest "${HostAlias}:${StageDir}/dn42-agent.service"
    Invoke-ScpUpload -LocalPath $IpdbServiceUnit -RemoteDest "${HostAlias}:${StageDir}/dn42-xmtr-ipdb.service"
    Invoke-ScpUpload -LocalPath $IpdbTimerUnit -RemoteDest "${HostAlias}:${StageDir}/dn42-xmtr-ipdb.timer"

    if ($Role -eq 'skyhk') {
        Invoke-ScpUpload -LocalPath $ServerBin -RemoteDest "${HostAlias}:${StageDir}/dn42-server"
        Invoke-ScpUpload -LocalPath $ServerUnit -RemoteDest "${HostAlias}:${StageDir}/dn42-server.service"
        if ($InitConfig) {
            Invoke-ScpUpload -LocalPath $ServerCfgTemplate -RemoteDest "${HostAlias}:${StageDir}/server.yaml"
            Invoke-ScpUpload -LocalPath $SkyhkAgentCfgTemplate -RemoteDest "${HostAlias}:${StageDir}/agent.yaml"
        }
    }
    elseif ($InitConfig) {
        Invoke-ScpUpload -LocalPath $Dn42AgentCfgTemplate -RemoteDest "${HostAlias}:${StageDir}/agent.yaml"
    }

    $InitFlag = if ($InitConfig) { '1' } else { '0' }
    $InstallXmtrFlag = if ($InstallXmtr) { '1' } else { '0' }
    Invoke-RemoteInstallScript -HostAlias $HostAlias -StageDir $StageDir -Script $RemoteInstallScript -Arguments @($StageDir, $Role, $InitFlag, $InstallXmtrFlag, $XmtrVersion)
    Write-Host "==> [$Role] deployment finished cleanly." -ForegroundColor Green
}

if ($Target -eq 'all' -or $Target -eq 'dn42') {
    Deploy-Node -Role 'dn42' -HostAlias $Dn42Host
}

if ($Target -eq 'all' -or $Target -eq 'skyhk') {
    Deploy-Node -Role 'skyhk' -HostAlias $SkyhkHost
}
