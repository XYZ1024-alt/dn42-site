#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Deploy XYZ1024 DN42 binaries, systemd units, and optional xmtr runtime to skyhk and/or dn42 via Windows OpenSSH.

.DESCRIPTION
    Builds linux/amd64 binaries (unless -SkipBuild), uploads binaries, hardened systemd units
    (including dn42-xmtr-ipdb.{service,timer}), and scripts/remote-install.sh via Windows OpenSSH
    (compatible with 1Password SSH agent), backs up existing binaries (.prev) before atomic swap,
    reloads & restarts systemd services, runs /healthz checks, and rolls back automatically on failure.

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
$RemoteInstallScriptPath = Join-Path $PSScriptRoot 'remote-install.sh'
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
        [Parameter(Mandatory)][string]$ScriptPath,
        [string[]]$Arguments = @()
    )

    $TmpScript = Join-Path ([System.IO.Path]::GetTempPath()) ("dn42-remote-install-" + [System.Guid]::NewGuid().ToString('N') + '.sh')
    try {
        # Normalize to LF without UTF-8 BOM so Windows CRLF checkouts never break remote bash execution.
        $RawScript = [System.IO.File]::ReadAllText($ScriptPath, [System.Text.UTF8Encoding]::new($false))
        $Normalized = (($RawScript -replace "`r`n", "`n") -replace "`r", "`n").TrimEnd("`n") + "`n"
        [System.IO.File]::WriteAllText($TmpScript, $Normalized, [System.Text.UTF8Encoding]::new($false))
        Invoke-ScpUpload -LocalPath $TmpScript -RemoteDest "${HostAlias}:${StageDir}/remote-install.sh"
    }
    finally {
        Remove-Item -LiteralPath $TmpScript -Force -ErrorAction SilentlyContinue
    }

    $QuotedArgs = ($Arguments | ForEach-Object { "'" + ($_ -replace "'", "'""'""'") + "'" }) -join ' '
    $RemoteCmd = "bash '${StageDir}/remote-install.sh' $QuotedArgs"
    & $SshExe -T $HostAlias $RemoteCmd
    if ($LASTEXITCODE -ne 0) {
        throw "Remote install failed on $HostAlias with exit code $LASTEXITCODE"
    }
}

function Deploy-Node {
    param(
        [Parameter(Mandatory)][ValidateSet('skyhk', 'dn42')][string]$Role,
        [Parameter(Mandatory)][string]$HostAlias
    )

    Write-Host ""
    Write-Host "==> Deploying [$Role] to $HostAlias" -ForegroundColor Cyan

    $RequiredFiles = [System.Collections.Generic.List[string]]::new()
    $RequiredFiles.Add($RemoteInstallScriptPath)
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
    Invoke-RemoteInstallScript -HostAlias $HostAlias -StageDir $StageDir -ScriptPath $RemoteInstallScriptPath -Arguments @($StageDir, $Role, $InitFlag, $InstallXmtrFlag, $XmtrVersion)
    Write-Host "==> [$Role] deployment finished cleanly." -ForegroundColor Green
}

if ($Target -eq 'all' -or $Target -eq 'dn42') {
    Deploy-Node -Role 'dn42' -HostAlias $Dn42Host
}

if ($Target -eq 'all' -or $Target -eq 'skyhk') {
    Deploy-Node -Role 'skyhk' -HostAlias $SkyhkHost
}
