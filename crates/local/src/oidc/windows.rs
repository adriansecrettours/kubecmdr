//! Windows filesystem boundaries for private OIDC data.
use super::store::failure;
use kubecmdr_core::KResult;
use std::{
    fs::{File, OpenOptions},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, LocalFree, ERROR_ALREADY_EXISTS},
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
    System::{
        SystemServices::ACCESS_ALLOWED_ACE_TYPE,
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

struct Local(*mut std::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: Each successful Win32 allocation has one owner.
        unsafe {
            LocalFree(self.0);
        }
    }
}

fn user_sid() -> KResult<Box<[usize; 32]>> {
    token_info(TokenUser)
}

fn token_info(class: TOKEN_INFORMATION_CLASS) -> KResult<Box<[usize; 32]>> {
    // TOKEN_USER contains a pointer into this aligned buffer. Keep the
    // allocation stable even when returning the box to the caller.
    let mut buffer = Box::new([0usize; 32]);
    let mut token = null_mut();
    let mut length = 0;
    // SAFETY: Token handle is live through the query, and the API checks
    // the buffer length before writing the header and variable-length SID.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(failure());
        }
        let ok = GetTokenInformation(
            token,
            class,
            buffer.as_mut_ptr().cast(),
            std::mem::size_of_val(&*buffer) as u32,
            &mut length,
        );
        CloseHandle(token);
        if ok == 0 {
            return Err(failure());
        }
    }
    Ok(buffer)
}

// Elevated Windows tokens may assign newly created files to Administrators.
// Only accept that group when it is this token's actual default owner.
// Both callers still require an effective allow entry for the user SID.
unsafe fn administrator_owner(owner: PSID, user: PSID) -> KResult<bool> {
    if owner.is_null() {
        return Err(failure());
    }
    // SAFETY: owner and user are live SIDs from GetSecurityInfo and TokenUser.
    // The aligned token buffer holds the default owner through the comparison.
    unsafe {
        if EqualSid(owner, user) != 0 {
            return Ok(false);
        }
        let default_owner = token_info(TokenOwner)?;
        if IsWellKnownSid(owner, WinBuiltinAdministratorsSid) == 0
            || EqualSid(owner, (*default_owner.as_ptr().cast::<TOKEN_OWNER>()).Owner) == 0
        {
            return Err(failure());
        }
    }
    Ok(true)
}

fn create_private(path: &Path) -> KResult<()> {
    let user = user_sid()?;
    let mut text = null_mut();
    let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // SAFETY: Convert the live token's SID to a NUL-terminated string.
    // Both Win32 allocations outlive their uses, including CreateDirectoryW.
    unsafe {
        if ConvertSidToStringSidW((*user.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut text) == 0 {
            return Err(failure());
        }
        let _text = Local(text.cast());
        let mut len = 0;
        while *text.add(len) != 0 {
            len += 1;
        }
        let sid =
            String::from_utf16(std::slice::from_raw_parts(text, len)).map_err(|_| failure())?;
        let sddl: Vec<_> = format!("O:{sid}D:P(A;OICI;FA;;;{sid})")
            .encode_utf16()
            .chain([0])
            .collect();
        let mut descriptor = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        ) == 0
        {
            return Err(failure());
        }
        let _descriptor = Local(descriptor);
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor,
            bInheritHandle: 0,
        };
        if CreateDirectoryW(path.as_ptr(), &attributes) == 0
            && GetLastError() != ERROR_ALREADY_EXISTS
        {
            return Err(failure());
        }
    }
    Ok(())
}

pub(super) fn no_follow(opts: &mut OpenOptions) {
    opts.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
}

pub(super) fn inspect(file: &File, directory: bool) -> KResult<BY_HANDLE_FILE_INFORMATION> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The file handle and output live through the call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(failure());
    }
    Ok(info)
}

pub(super) fn check_private(file: &File, directory: bool) -> KResult<()> {
    inspect(file, directory)?;
    let user = user_sid()?;
    let (mut owner, mut acl, mut descriptor) = (null_mut(), null_mut(), null_mut());
    // SAFETY: GetSecurityInfo returns pointers into the descriptor owned
    // below. Read only the single standard allow ACE after checking its type.
    unsafe {
        if GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        ) != 0
        {
            return Err(failure());
        }
        let _descriptor = Local(descriptor);
        let (mut control, mut revision) = (0, 0);
        if directory
            && (GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) == 0
                || control & SE_DACL_PROTECTED == 0)
        {
            return Err(failure());
        }
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let mut entry = null_mut();
        administrator_owner(owner, sid)?;
        if acl.is_null()
            || (*acl).AceCount != 1
            || GetAce(acl, 0, &mut entry) == 0
            || (*entry.cast::<ACE_HEADER>()).AceType as u32 != ACCESS_ALLOWED_ACE_TYPE
        {
            return Err(failure());
        }
        let ace = entry.cast::<ACCESS_ALLOWED_ACE>();
        let flags = (*ace).Header.AceFlags as u32;
        if (*ace).Mask != FILE_ALL_ACCESS
            || EqualSid(std::ptr::addr_of_mut!((*ace).SidStart).cast(), sid) == 0
            || (directory && flags != (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE))
            || (!directory && flags & !INHERITED_ACE != 0)
        {
            return Err(failure());
        }
    }
    Ok(())
}

// Keep every directory handle open without FILE_SHARE_DELETE through
// replacement. Disallow junctions even in the profile's parent directories.
pub(super) fn protected_dir(home: &Path, dir: &Path) -> KResult<Vec<File>> {
    let mut pins = Vec::new();
    let mut current = home.to_path_buf();
    for component in std::iter::once(None).chain(
        dir.strip_prefix(home)
            .map_err(|_| failure())?
            .iter()
            .map(Some),
    ) {
        if let Some(name) = component {
            current.push(name);
            if current == dir {
                create_private(dir)?;
            } else if let Err(e) = std::fs::create_dir(&current) {
                if e.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(failure());
                }
            }
        }
        let mut opts = File::options();
        no_follow(&mut opts);
        let file = opts.read(true).open(&current).map_err(|_| failure())?;
        if current == dir {
            check_private(&file, true)?;
        } else {
            inspect(&file, true)?;
        }
        pins.push(file);
    }
    Ok(pins)
}

pub(super) fn identity(info: &BY_HANDLE_FILE_INFORMATION) -> (u32, u64) {
    (
        info.dwVolumeSerialNumber,
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    )
}

// GetFinalPathNameByHandleW (via canonicalize) supplies the filesystem's
// spelling, including for short names and non-ASCII case aliases. Keep
// exact UTF-16 for distinct names on case-sensitive directories.
pub(super) fn lock_key(path: &Path) -> KResult<String> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use ring::digest::{digest, SHA256};
    let resolved = path.canonicalize().map_err(|_| failure())?;
    let mut options = File::options();
    no_follow(&mut options);
    let parent = options
        .read(true)
        .open(resolved.parent().ok_or_else(failure)?)
        .map_err(|_| failure())?;
    let id = identity(&inspect(&parent, true)?);
    let mut bytes = id.0.to_le_bytes().to_vec();
    bytes.extend(id.1.to_le_bytes());
    bytes.extend(
        resolved
            .file_name()
            .ok_or_else(failure)?
            .encode_wide()
            .flat_map(u16::to_le_bytes),
    );
    Ok(URL_SAFE_NO_PAD.encode(digest(&SHA256, &bytes)))
}

#[derive(PartialEq, Eq, serde::Serialize)]
pub(in crate::oidc) struct Permissions {
    administrator_owned: bool,
    protected: bool,
    acl: Vec<u8>,
}

// Accept ordinary profile inheritance. Fail closed on missing DACLs,
// conditional or object-specific grants and any other allowed principal.
pub(super) fn permissions(file: &File) -> KResult<Permissions> {
    let user = user_sid()?;
    let (mut owner, mut acl, mut descriptor) = (null_mut(), null_mut(), null_mut());
    // SAFETY: all pointers borrowed from the kernel-supplied security
    // descriptor remain valid until Local drops after the ACL copy.
    unsafe {
        if GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        ) != 0
        {
            return Err(failure());
        }
        let _descriptor = Local(descriptor);
        let (mut control, mut revision) = (0, 0);
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        let administrator_owned = administrator_owner(owner, sid)?;
        if acl.is_null()
            || IsValidAcl(acl) == 0
            || GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) == 0
        {
            return Err(failure());
        }
        let mut user_access = false;
        let mut length = std::mem::size_of::<ACL>();
        for i in 0..(*acl).AceCount {
            let mut entry = null_mut();
            if GetAce(acl, i.into(), &mut entry) == 0 {
                return Err(failure());
            }
            let header = &*entry.cast::<ACE_HEADER>();
            length += usize::from(header.AceSize);
            if u32::from(header.AceType)
                == windows_sys::Win32::System::SystemServices::ACCESS_DENIED_ACE_TYPE
            {
                continue;
            }
            if u32::from(header.AceType) != ACCESS_ALLOWED_ACE_TYPE {
                return Err(failure());
            }
            let trustee =
                std::ptr::addr_of_mut!((*entry.cast::<ACCESS_ALLOWED_ACE>()).SidStart).cast();
            if EqualSid(trustee, sid) != 0 {
                user_access |= u32::from(header.AceFlags) & INHERIT_ONLY_ACE == 0
                    && (*entry.cast::<ACCESS_ALLOWED_ACE>()).Mask == FILE_ALL_ACCESS;
            } else if IsWellKnownSid(trustee, WinLocalSystemSid) == 0
                && IsWellKnownSid(trustee, WinBuiltinAdministratorsSid) == 0
            {
                return Err(failure());
            }
        }
        if administrator_owned && !user_access {
            return Err(failure());
        }
        // Exclude unused capacity and header padding from comparisons.
        let bytes = std::slice::from_raw_parts(acl.cast::<u8>(), length);
        Ok(Permissions {
            administrator_owned,
            protected: control & SE_DACL_PROTECTED != 0,
            acl: bytes[std::mem::size_of::<ACL>()..].to_vec(),
        })
    }
}

impl Permissions {
    pub(super) fn apply(&self, file: &File) -> KResult<()> {
        // Rebuild an aligned ACL from the validated ACEs.
        let size = std::mem::size_of::<ACL>() + self.acl.len();
        let mut buffer = vec![0u32; size.div_ceil(4)];
        let acl = buffer.as_mut_ptr().cast::<ACL>();
        let flags = if self.protected {
            PROTECTED_DACL_SECURITY_INFORMATION
        } else {
            UNPROTECTED_DACL_SECURITY_INFORMATION
        };
        // SAFETY: the ACL buffer is aligned and lives through SetSecurityInfo.
        unsafe {
            if InitializeAcl(acl, size as u32, ACL_REVISION) == 0
                || AddAce(
                    acl,
                    ACL_REVISION,
                    u32::MAX,
                    self.acl.as_ptr().cast(),
                    self.acl.len() as u32,
                ) == 0
                || SetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION | flags,
                    null_mut(),
                    null_mut(),
                    acl,
                    null_mut(),
                ) != 0
            {
                return Err(failure());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_lock_directory_and_file_survive_reopen() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("AppData/Local/kubecmdr/oidc-locks");
        for _ in 0..2 {
            let _pins = protected_dir(home.path(), &dir).expect("pin private lock directory");
            let mut options = File::options();
            no_follow(&mut options);
            let lock = options
                .read(true)
                .write(true)
                .truncate(false)
                .create(true)
                .open(dir.join("test"))
                .expect("open lock");
            check_private(&lock, false).expect("private lock permissions");
            lock.lock().expect("lock file");
        }
    }
}
