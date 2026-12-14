function Assert-ReleaseSignature([string]$Path, [string]$TestThumbprint) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction Stop
    if ($TestThumbprint) {
        if ($env:GITHUB_REF_TYPE -ne 'branch' -or $signature.Status -ne 'Valid' -or
            $signature.SignatureType -ne 'Authenticode' -or
            $signature.SignerCertificate.Thumbprint -ne $TestThumbprint) {
            throw "Expected this preview's self-signed certificate on $Path"
        }
        return
    }
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
        !$signature.TimeStamperCertificate -or !$env:WINDOWS_SIGNER_SUBJECT -or
        $signature.SignerCertificate.Subject -cne $env:WINDOWS_SIGNER_SUBJECT) {
        throw "Expected a valid, timestamped Authenticode signature from the configured publisher on $Path"
    }
}
