$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot/windows-signature.ps1"

function Expect-Failure([scriptblock]$Action, [string]$Message) {
    try { & $Action } catch {
        if ($_.Exception.Message -like "*$Message*") { return }
        throw
    }
    throw "Expected failure containing $Message"
}

# Exercise the policy without a certificate, account or access to a signing service.
function Get-AuthenticodeSignature($LiteralPath, $ErrorAction) {
    return $script:result
}

$env:WINDOWS_SIGNER_SUBJECT = 'CN=Example'
$result = @{
    Status = 'Valid'
    SignatureType = 'Authenticode'
    SignerCertificate = @{ Subject = 'CN=Example' }
    TimeStamperCertificate = @{ Subject = 'CN=Timestamp' }
}
Assert-ReleaseSignature 'test.exe'
foreach ($field in @('Status','SignatureType','SignerCertificate','TimeStamperCertificate')) {
    $original = $result[$field]
    $result[$field] = switch ($field) {
        Status { 'NotSigned' }
        SignatureType { 'Catalog' }
        SignerCertificate { @{ Subject = 'CN=Other' } }
        TimeStamperCertificate { $null }
    }
    Expect-Failure { Assert-ReleaseSignature 'test.exe' } 'Expected a valid'
    $result[$field] = $original
}

$env:AZURE_CLIENT_ID = $env:AZURE_TENANT_ID = $env:AZURE_SUBSCRIPTION_ID = 'fixture'
$env:SIGNING_ACCOUNT = 'account'
$env:SIGNING_PROFILE = ''
$env:SIGNING_ENDPOINT = 'https://eus.codesigning.azure.net'
$prepare = { & "$PSScriptRoot/prepare-windows-signing.ps1" }
Expect-Failure $prepare 'SIGNING_PROFILE'
$env:SIGNING_PROFILE = 'profile'
$env:RUNNER_TEMP = [IO.Directory]::CreateTempSubdirectory().FullName
try {
    & $prepare
    $metadata = Get-Content "$env:RUNNER_TEMP/signing-metadata.json" -Raw | ConvertFrom-Json
    if ($metadata.CertificateProfileName -ne 'profile') { throw 'Incorrect signing profile' }
    $env:SIGNING_ENDPOINT = 'https://example.org'
    Expect-Failure $prepare 'regional Microsoft'
} finally {
    Remove-Item -LiteralPath $env:RUNNER_TEMP -Recurse -Force
}
'Signing policy checks passed'

$pin = 'AB' * 20
$env:GITHUB_REF_TYPE = 'branch'
$result.SignerCertificate.Thumbprint = $pin
$result.TimeStamperCertificate = $null
Assert-ReleaseSignature 'test.exe' $pin
Expect-Failure { Assert-ReleaseSignature 'test.exe' ('CD' * 20) } 'self-signed'
$result.Status = 'HashMismatch'
Expect-Failure { Assert-ReleaseSignature 'test.exe' $pin } 'self-signed'
$result.Status = 'Valid'
$env:GITHUB_REF_TYPE = 'tag'
Expect-Failure { Assert-ReleaseSignature 'test.exe' $pin } 'self-signed'
Expect-Failure { & "$PSScriptRoot/build-signed-windows.ps1" -TestThumbprint $pin } 'requires a branch'
'Preview policy checks passed'

$env:KUBECMDR_DESKTOP_OAUTH_JSON = $null
Expect-Failure { & "$PSScriptRoot/build-signed-windows.ps1" } 'Invalid Google Desktop OAuth client'
$env:KUBECMDR_DESKTOP_OAUTH_JSON = '{"installed":{"client_id":"test","client_secret":"example"}}'
node "$PSScriptRoot/check-desktop-oauth.mjs"
if ($LASTEXITCODE -ne 0) { throw 'Expected a valid desktop client' }
