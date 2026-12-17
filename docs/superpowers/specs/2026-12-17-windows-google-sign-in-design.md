# Google Sign-In in Windows releases

## Goal

On a fresh profile, both the installed and portable Windows app should offer **Sign in with Google** immediately. Browser consent and account storage in Windows Credential Manager stay unchanged.

## Approaches

The user chose bundling the desktop client at release time, matching macOS. This requires one protected release setting. Manual import works today but requires each user to obtain a client. Keep it as an override. A separate download at first launch would add a network dependency and a new failure mode.

## Proposed release changes

An administrator provisions an approved Google Desktop OAuth JSON as `WINDOWS_RELEASE_DESKTOP_OAUTH_JSON` in the protected `windows-signing` environment before the next release. Keep the macOS environment separate. The desktop client is distributed in the executable. Never use web credentials or user tokens.

Only the signed tag build step maps that setting to `KUBECMDR_DESKTOP_OAUTH_JSON`. Reuse the macOS validation before compiling either package. Stop on missing or malformed configuration without logging its contents. Keep branch previews, local defaults, existing accounts and custom client selection unchanged. Existing downloads require replacement.

## Verification

Test workflow scope and validation with synthetic inputs. Update release instructions, user guides and release notes. On Windows, check each package with a fresh profile, complete browser consent, restart and verify the account persists. Also check cancellation and custom client import.
