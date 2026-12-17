param([string]$TestThumbprint)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($TestThumbprint) {
    if ($env:GITHUB_REF_TYPE -ne 'branch' -or $TestThumbprint -notmatch '^[A-F0-9]{40}$') {
        throw 'Test signing requires a branch and a certificate thumbprint'
    }
} elseif ($env:GITHUB_REF_TYPE -ne 'tag') { throw 'Trusted signing requires a release tag' }

if ($env:GITHUB_REF_TYPE -eq 'tag') {
    node "$PSScriptRoot/check-desktop-oauth.mjs"
    if ($LASTEXITCODE -ne 0) { throw 'Invalid Google Desktop OAuth client' }
}

$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Where-Object { [version]$_.Directory.Parent.Name -ge [version]'10.0.22621.0' } |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (!$tool) { throw 'Windows SDK SignTool 10.0.22621.0 or newer is required' }

$temp = $env:RUNNER_TEMP
if ($TestThumbprint) {
    $arguments = @('sign','/fd','SHA256','/s','My','/sha1',$TestThumbprint)
} else {
    $client = "$temp/signing-client.zip"
    Invoke-WebRequest 'https://api.nuget.org/v3-flatcontainer/microsoft.trusted.signing.client/1.0.95/microsoft.trusted.signing.client.1.0.95.nupkg' -OutFile $client
    if ((Get-FileHash $client).Hash -ne '3bfcf1e0a3cb42af1692f0a8ed45c15de070c2de86f28a59b2795d904d8a920f') {
        throw 'Microsoft signing client checksum mismatch'
    }
    Expand-Archive $client "$temp/signing-client"
    $arguments = @('sign','/fd','SHA256','/tr','http://timestamp.acs.microsoft.com','/td','SHA256',
        '/dlib',"$temp/signing-client/bin/x64/Azure.CodeSigning.Dlib.dll",'/dmdf',"$temp/signing-metadata.json")
}

# Tauri signs the NSIS payload after patching its bundle marker, then signs setup.
$config = "$temp/tauri-signing.json"
$command = @{ cmd = $tool.FullName; args = $arguments + @('%1') }
@{ bundle = @{ windows = @{ signCommand = $command } } } |
    ConvertTo-Json -Depth 6 | Set-Content $config -Encoding utf8NoBOM
npm run tauri build -- --runner "$temp/audit-runner.cmd" --config $config --bundles nsis -- --locked
if ($LASTEXITCODE -ne 0) { throw 'Signed NSIS build failed' }

# Tauri restores the original portable file after packaging.
$portable = Join-Path $PSScriptRoot '../target/release/kubecmdr.exe'
if ((Get-AuthenticodeSignature -LiteralPath $portable).Status -eq 'NotSigned') {
    & $tool.FullName @arguments $portable
    if ($LASTEXITCODE -ne 0) { throw 'Portable signing failed' }
}
