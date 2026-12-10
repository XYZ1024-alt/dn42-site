#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Build the XYZ1024 DN42 frontend and Go binaries (server & agent).

.DESCRIPTION
    1. Builds web/ with pnpm and cleanly syncs web/dist into internal/webui/dist.
    2. Cross-compiles static linux/amd64 binaries (CGO_ENABLED=0) into dist/.
    3. Optionally compiles native host binaries for local testing when -Native is passed.

.PARAMETER Native
    Also build native host binaries (dist/dn42-server[.exe] and dist/dn42-agent[.exe]).

.PARAMETER SkipFrontend
    Skip pnpm frontend build and internal/webui/dist synchronization.

.PARAMETER Version
    Override the embedded main.version string (defaults to `git describe --tags --always --dirty`, or `dev`).
#>
[CmdletBinding()]
param(
    [switch]$Native,
    [switch]$SkipFrontend,
    [string]$Version = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory)]
        [string]$FilePath,
        [Parameter(Mandatory)]
        [string[]]$Arguments,
        [string]$Description = ''
    )

    if ($Description) {
        Write-Host "==> $Description" -ForegroundColor Cyan
    }

    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $FilePath $($Arguments -join ' ')"
    }
}

function Resolve-BuildVersion {
    param(
        [Parameter(Mandatory)]
        [string]$RepositoryRoot,
        [string]$Override = ''
    )

    if (-not [string]::IsNullOrWhiteSpace($Override)) {
        return $Override.Trim()
    }

    if (Get-Command 'git' -ErrorAction SilentlyContinue) {
        $prevErrPref = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $output = @(& git -C $RepositoryRoot describe --tags --always --dirty 2>$null)
            $exitCode = if (Test-Path Variable:LASTEXITCODE) { $LASTEXITCODE } else { 1 }
            if ($exitCode -eq 0 -and $output.Count -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$output[0])) {
                return ([string]$output[0]).Trim()
            }
        }
        finally {
            $ErrorActionPreference = $prevErrPref
        }
    }

    return 'dev'
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$WebDir = Join-Path $RepoRoot 'web'
$WebDistDir = Join-Path $WebDir 'dist'
$EmbedDistDir = Join-Path $RepoRoot 'internal' 'webui' 'dist'
$OutDir = Join-Path $RepoRoot 'dist'

if (-not (Get-Command 'go' -ErrorAction SilentlyContinue)) {
    throw 'Go toolchain not found in PATH.'
}

# Resolve build version before syncing frontend artifacts into tracked internal/webui/dist/
$BuildVersion = Resolve-BuildVersion -RepositoryRoot $RepoRoot -Override $Version
$LdFlags = "-s -w -X main.version=$BuildVersion"
Write-Host "==> Using build version: $BuildVersion" -ForegroundColor Cyan

if (-not $SkipFrontend) {
    if (-not (Get-Command 'pnpm' -ErrorAction SilentlyContinue)) {
        throw 'pnpm not found in PATH.'
    }

    $NodeModulesDir = Join-Path $WebDir 'node_modules'
    $LockfilePath = Join-Path $WebDir 'pnpm-lock.yaml'
    if (-not (Test-Path -LiteralPath $NodeModulesDir)) {
        if (Test-Path -LiteralPath $LockfilePath) {
            Invoke-CheckedCommand -FilePath 'pnpm' -Arguments @('--dir', $WebDir, 'install', '--frozen-lockfile') -Description 'Installing frontend dependencies (frozen lockfile)'
        }
        else {
            Invoke-CheckedCommand -FilePath 'pnpm' -Arguments @('--dir', $WebDir, 'install') -Description 'Installing frontend dependencies'
        }
    }

    Invoke-CheckedCommand -FilePath 'pnpm' -Arguments @('--dir', $WebDir, 'build') -Description 'Building frontend (web/dist)'

    $BuiltIndex = Join-Path $WebDistDir 'index.html'
    if (-not (Test-Path -LiteralPath $BuiltIndex)) {
        throw "Frontend build succeeded but $BuiltIndex was not found."
    }

    Write-Host "==> Syncing web/dist -> internal/webui/dist" -ForegroundColor Cyan
    if (-not (Test-Path -LiteralPath $EmbedDistDir)) {
        New-Item -ItemType Directory -Path $EmbedDistDir -Force | Out-Null
    }

    # Remove previous build artifacts while preserving .gitkeep
    Get-ChildItem -LiteralPath $EmbedDistDir -Force | Where-Object { $_.Name -ne '.gitkeep' } | Remove-Item -Recurse -Force
    Get-ChildItem -LiteralPath $WebDistDir -Force | Copy-Item -Destination $EmbedDistDir -Recurse -Force
}

if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

$PrevCgo = $env:CGO_ENABLED
$PrevGoos = $env:GOOS
$PrevGoarch = $env:GOARCH
$BuiltArtifacts = [System.Collections.Generic.List[string]]::new()

Push-Location -LiteralPath $RepoRoot
try {
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'linux'
    $env:GOARCH = 'amd64'

    $LinuxServer = Join-Path $OutDir 'dn42-server-linux-amd64'
    $LinuxAgent = Join-Path $OutDir 'dn42-agent-linux-amd64'

    Invoke-CheckedCommand -FilePath 'go' -Arguments @('build', '-trimpath', "-ldflags=$LdFlags", '-o', $LinuxServer, './cmd/server') -Description 'Cross-compiling dn42-server (linux/amd64)'
    $BuiltArtifacts.Add($LinuxServer)

    Invoke-CheckedCommand -FilePath 'go' -Arguments @('build', '-trimpath', "-ldflags=$LdFlags", '-o', $LinuxAgent, './cmd/agent') -Description 'Cross-compiling dn42-agent (linux/amd64)'
    $BuiltArtifacts.Add($LinuxAgent)

    if ($Native) {
        $env:CGO_ENABLED = '0'
        Remove-Item Env:GOOS -ErrorAction SilentlyContinue
        Remove-Item Env:GOARCH -ErrorAction SilentlyContinue

        $ExeSuffix = if ($env:OS -eq 'Windows_NT') { '.exe' } else { '' }
        $NativeServer = Join-Path $OutDir "dn42-server$ExeSuffix"
        $NativeAgent = Join-Path $OutDir "dn42-agent$ExeSuffix"

        Invoke-CheckedCommand -FilePath 'go' -Arguments @('build', '-trimpath', "-ldflags=$LdFlags", '-o', $NativeServer, './cmd/server') -Description "Building native dn42-server$ExeSuffix"
        $BuiltArtifacts.Add($NativeServer)

        Invoke-CheckedCommand -FilePath 'go' -Arguments @('build', '-trimpath', "-ldflags=$LdFlags", '-o', $NativeAgent, './cmd/agent') -Description "Building native dn42-agent$ExeSuffix"
        $BuiltArtifacts.Add($NativeAgent)
    }
}
finally {
    Pop-Location
    if ($null -eq $PrevCgo) { Remove-Item Env:CGO_ENABLED -ErrorAction SilentlyContinue } else { $env:CGO_ENABLED = $PrevCgo }
    if ($null -eq $PrevGoos) { Remove-Item Env:GOOS -ErrorAction SilentlyContinue } else { $env:GOOS = $PrevGoos }
    if ($null -eq $PrevGoarch) { Remove-Item Env:GOARCH -ErrorAction SilentlyContinue } else { $env:GOARCH = $PrevGoarch }
}

Write-Host ''
Write-Host 'Build complete:' -ForegroundColor Green
foreach ($Artifact in $BuiltArtifacts) {
    $FileInfo = Get-Item -LiteralPath $Artifact
    $SizeMB = [Math]::Round($FileInfo.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $FileInfo.FullName, $SizeMB)
}
