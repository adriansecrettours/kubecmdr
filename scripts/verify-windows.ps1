param([Parameter(Mandatory)][string]$Version, [switch]$RequireSignature, [string]$TestThumbprint)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$release = Join-Path $PSScriptRoot '../target/release'
$exe = Join-Path $release 'kubecmdr.exe'
$setups = @(Get-ChildItem "$release/bundle/nsis/*-setup.exe" -File)
if ($setups.Count -ne 1 -or $setups[0].Name -cne "kubecmdr_${Version}_x64-setup.exe") {
    throw "Expected one x64 NSIS installer for kubecmdr $Version"
}

$reader = [IO.BinaryReader]::new([IO.File]::OpenRead($exe))
try {
    if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'Missing MZ header' }
    $reader.BaseStream.Position = 0x3c
    $reader.BaseStream.Position = $reader.ReadUInt32()
    if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
        throw 'Expected an AMD64 PE executable'
    }
} finally {
    $reader.Dispose()
}

$outDir = Join-Path $PSScriptRoot '../target/windows'
function Stage-File($source, $name) {
    $dest = Join-Path $outDir $name
    New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
    Copy-Item -LiteralPath $source -Destination $dest -Force
    $hash = (Get-FileHash $dest -Algorithm SHA256).Hash
    "$hash  $(Split-Path $dest -Leaf)" | Set-Content "$dest.sha256" -Encoding ascii
    return $dest
}

$portable = Stage-File $exe 'portable/kubecmdr.exe'
$setup = Stage-File $setups[0].FullName 'installer/kubecmdr-setup.exe'
$comparisonArgs = @()
if ($RequireSignature) {
    . "$PSScriptRoot/windows-signature.ps1"
    Assert-ReleaseSignature $portable $TestThumbprint
    Assert-ReleaseSignature $setup $TestThumbprint
    $comparisonArgs = @('--signed')
}
function Test-AppLaunch([string]$Path) {
    $app = Start-Process -FilePath $Path -WorkingDirectory (Split-Path $Path) -PassThru
    try {
        $deadline = (Get-Date).AddSeconds(45)
        do {
            Start-Sleep -Milliseconds 500
            $app.Refresh()
            if ($app.HasExited) { throw "App exited during startup: $Path" }
        } until ($app.MainWindowHandle -ne 0 -or (Get-Date) -ge $deadline)
        if ($app.MainWindowHandle -eq 0) { throw "App did not open a window: $Path" }
    } finally {
        if (!$app.HasExited) {
            $null = $app.CloseMainWindow()
            if (!$app.WaitForExit(5000)) { $app.Kill($true); $app.WaitForExit() }
        }
    }
}

$temp = [IO.Directory]::CreateTempSubdirectory('kubecmdr-').FullName
try {
    $copy = Join-Path $temp 'kubecmdr.exe'
    Copy-Item $portable $copy
    Test-AppLaunch $copy

    # NSIS requires /D to be the final argument, without quotes.
    $install = Join-Path $temp 'installed'
    $result = Start-Process $setup -ArgumentList "/S /D=$install" -PassThru -Wait
    if ($result.ExitCode -ne 0) { throw "Setup failed ($($result.ExitCode))" }
    $installed = Join-Path $install 'kubecmdr.exe'
    try {
        $payload = @(Get-ChildItem -LiteralPath $install -Force)
        if ($payload.Count -ne 2 -or @($payload | Where-Object {
            $_.PSIsContainer -or $_.LinkType -or $_.Name -notin @('kubecmdr.exe', 'uninstall.exe')
        }).Count) { throw 'Unexpected installer payload' }
        if ($RequireSignature) { Assert-ReleaseSignature $installed $TestThumbprint }
        node "$PSScriptRoot/check-windows-binary.mjs" $portable $installed @comparisonArgs
        if ($LASTEXITCODE -ne 0) { throw 'Installed binary verification failed' }
        Test-AppLaunch $installed
    } finally {
        $result = Start-Process "$install/uninstall.exe" -ArgumentList '/S' -Wait -PassThru
        if ($result.ExitCode -ne 0 -or (Test-Path $installed)) { throw 'Uninstall failed' }
    }
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force
}
