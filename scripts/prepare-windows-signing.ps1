$ErrorActionPreference = 'Stop'
$required = 'AZURE_CLIENT_ID','AZURE_TENANT_ID','AZURE_SUBSCRIPTION_ID',
            'SIGNING_ENDPOINT','SIGNING_ACCOUNT','SIGNING_PROFILE','WINDOWS_SIGNER_SUBJECT'
$missing = $required | Where-Object { [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($_)) }
if ($missing) { throw "Missing windows-signing variables: $($missing -join ', '). See docs/guides/windows.md" }
if ($env:SIGNING_ENDPOINT -notmatch '^https://[a-z0-9-]+\.codesigning\.azure\.net/?$') {
    throw 'Expected a regional Microsoft Artifact Signing endpoint'
}
@{
    Endpoint = $env:SIGNING_ENDPOINT
    CodeSigningAccountName = $env:SIGNING_ACCOUNT
    CertificateProfileName = $env:SIGNING_PROFILE
    ExcludeCredentials = @('ManagedIdentityCredential','WorkloadIdentityCredential','EnvironmentCredential')
} | ConvertTo-Json | Set-Content "$env:RUNNER_TEMP/signing-metadata.json" -Encoding utf8NoBOM
