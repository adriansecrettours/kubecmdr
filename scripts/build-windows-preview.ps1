param([Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:GITHUB_REF_TYPE -ne 'branch' -or $env:PREVIEW_RUNNER -ne 'github-hosted') {
    throw 'Test signing is restricted to branch previews on disposable GitHub runners'
}

$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=kubecmdr preview test signing' `
    -CertStoreLocation 'Cert:\CurrentUser\My' -KeyAlgorithm RSA -KeyLength 3072 `
    -KeyExportPolicy NonExportable -HashAlgorithm SHA256 -NotAfter (Get-Date).AddDays(90)
$pin = $cert.Thumbprint
$public = Join-Path $env:RUNNER_TEMP 'kubecmdr-preview.cer'
try {
    Export-Certificate -Cert $cert -FilePath $public | Out-Null
    & "$PSScriptRoot/build-signed-windows.ps1" -TestThumbprint $pin
} finally {
    Remove-Item "Cert:\CurrentUser\My\$pin" -DeleteKey -Force
}

# Trust only this public certificate for the duration of runner verification.
Import-Certificate -FilePath $public -CertStoreLocation 'Cert:\LocalMachine\Root' | Out-Null
try {
    & "$PSScriptRoot/verify-windows.ps1" -Version $Version -RequireSignature -TestThumbprint $pin
} finally {
    Remove-Item "Cert:\LocalMachine\Root\$pin" -Force
}
foreach ($kind in 'portable','installer') {
    Copy-Item $public "$PSScriptRoot/../target/windows/$kind/"
}
$digest = (Get-FileHash $public -Algorithm SHA256).Hash.ToLowerInvariant()
"KUBECMDR_PREVIEW_CERT_SHA256=$digest" | Out-File $env:GITHUB_ENV -Append
"Preview certificate SHA-256: $digest" | Out-File $env:GITHUB_STEP_SUMMARY -Append
