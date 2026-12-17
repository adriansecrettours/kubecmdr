# Keep synthetic homes off the hosted runner's shared, inherited ACL.
$ErrorActionPreference = 'Stop'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [System.Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner($user)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
    $user, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
))
$path = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString('N'))
[System.IO.FileSystemAclExtensions]::Create([System.IO.DirectoryInfo]::new($path), $acl)
"TMP=$path", "TEMP=$path" | Add-Content -LiteralPath $env:GITHUB_ENV
