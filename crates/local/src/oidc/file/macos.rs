use super::*;
use rustix::fs::{openat, renameat, unlinkat, AtFlags, Mode, OFlags};
use std::{
    fs::{File, Metadata},
    io::Read,
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};
pub(super) fn safe_file(meta: &Metadata, owner: u32) -> bool {
    meta.is_file() && meta.nlink() == 1 && meta.uid() == owner && meta.mode() & 0o7022 == 0
}

type Identity = (u64, u64);
fn identity(m: &Metadata) -> Identity {
    (m.dev(), m.ino())
}

const NOFOLLOW: OFlags = OFlags::NOFOLLOW
    .union(OFlags::CLOEXEC)
    .union(OFlags::NONBLOCK);

pub(crate) struct SharedFile {
    home: PathBuf,
    pub(super) path: PathBuf,
    chain: Vec<Identity>,
    parent: File,
    original: File,
    meta: Metadata,
    acl: Vec<u8>,
    pub(super) source: String,
}

impl SharedFile {
    pub(crate) fn inspect(home: &Path, path: &Path) -> KResult<Self> {
        let root = home.canonicalize().map_err(|_| unsafe_path())?;
        let relative = path
            .strip_prefix(home)
            .or_else(|_| path.strip_prefix(&root))
            .map_err(|_| unsafe_path())?;
        if !relative.starts_with(".kube")
            || relative.components().count() < 2
            || relative
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err(unsafe_path());
        }
        let owner = rustix::process::geteuid().as_raw();
        let mut parent = File::open(&root).map_err(|_| unsafe_path())?;
        let mut chain = Vec::new();
        for part in std::iter::once(None).chain(relative.parent().unwrap().iter().map(Some)) {
            if let Some(part) = part {
                parent = openat(&parent, part, NOFOLLOW | OFlags::DIRECTORY, Mode::empty())
                    .map_err(|_| unsafe_path())?
                    .into();
            }
            let m = parent.metadata().map_err(|_| unsafe_path())?;
            if !m.is_dir() || m.uid() != owner || m.mode() & 0o022 != 0 {
                return Err(unsafe_path());
            }
            chain.push(identity(&m));
        }
        let path = root.join(relative);
        let mut original: File =
            openat(&parent, path.file_name().unwrap(), NOFOLLOW, Mode::empty())
                .map_err(|_| unsafe_path())?
                .into();
        let meta = original.metadata().map_err(|_| unsafe_path())?;
        if !safe_file(&meta, owner) {
            return Err(unsafe_path());
        }
        let acl = acl::read(&original)?;
        let mut source = String::new();
        original
            .read_to_string(&mut source)
            .map_err(|_| unsafe_path())?;
        Ok(Self {
            home: home.into(),
            path,
            chain,
            parent,
            original,
            meta,
            acl,
            source,
        })
    }

    pub(in crate::oidc) fn directories(&self) -> &[Identity] {
        &self.chain
    }

    pub(super) fn permissions(&self, file: &File) -> KResult<()> {
        use rustix::fs::{fchmod, fchown, Gid};
        if file.metadata().map_err(|_| unsafe_path())?.gid() != self.meta.gid() {
            fchown(file, None, Some(Gid::from_raw(self.meta.gid()))).map_err(|_| unsafe_path())?;
        }
        // Restore deny entries before making the file group/world readable.
        acl::apply(&self.original, file, &self.acl)?;
        fchmod(file, Mode::from_raw_mode((self.meta.mode() & 0o777) as _))
            .map_err(|_| unsafe_path())?;
        let after = file.metadata().map_err(|_| unsafe_path())?;
        if after.uid() != self.meta.uid()
            || after.gid() != self.meta.gid()
            || after.mode() != self.meta.mode()
            || acl::read(file)? != self.acl
        {
            return Err(unsafe_path());
        }
        Ok(())
    }

    pub(super) fn temporary(&self, b: &OidcBinding) -> KResult<Temporary<'_>> {
        // A pinned parent may have moved outside .kube since inspection.
        self.check_snapshot(b)?;
        Temporary::new(&self.parent)
    }

    pub(super) fn check_snapshot(&self, b: &OidcBinding) -> KResult<()> {
        // Reopen from the trusted root, never from a path supplied by the UI.
        let now = Self::inspect(&self.home, &b.registered_path)?;
        if now.chain != self.chain
            || identity(&now.meta) != identity(&self.meta)
            || now.meta.mode() != self.meta.mode()
            || now.meta.gid() != self.meta.gid()
            || now.acl != self.acl
            || now.source != self.source
        {
            return Err(conflict());
        }
        Ok(())
    }
}

pub(super) struct Temporary<'a> {
    parent: &'a File,
    pub(super) file: File,
    name: String,
}
impl<'a> Temporary<'a> {
    fn new(parent: &'a File) -> KResult<Self> {
        use ring::rand::{SecureRandom, SystemRandom};
        let mut bytes = [0; 16];
        SystemRandom::new()
            .fill(&mut bytes)
            .map_err(|_| unsafe_path())?;
        let name = format!(".kubecraft-{:032x}", u128::from_be_bytes(bytes));
        let file = openat(
            parent,
            &name,
            NOFOLLOW | OFlags::CREATE | OFlags::EXCL | OFlags::RDWR,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|_| unsafe_path())?
        .into();
        let temp = Self { parent, file, name };
        if !acl::read(&temp.file)?.is_empty() {
            return Err(unsafe_path());
        }
        Ok(temp)
    }
    pub(super) fn commit(mut self, dest: &std::ffi::OsStr) -> KResult<()> {
        let meta = self.file.metadata().map_err(|_| unsafe_path())?;
        let entry = rustix::fs::statat(self.parent, &self.name, AtFlags::SYMLINK_NOFOLLOW)
            .map_err(|_| unsafe_path())?;
        if entry.st_ino != meta.ino() || meta.nlink() != 1 {
            return Err(conflict());
        }
        #[cfg(test)]
        let dest = if FAIL_RENAME.replace(false) {
            std::ffi::OsStr::new("")
        } else {
            dest
        };
        renameat(self.parent, &self.name, self.parent, dest).map_err(|_| unsafe_path())?;
        self.name.clear();
        self.parent.sync_all().map_err(|_| unsafe_path())
    }
}
impl Drop for Temporary<'_> {
    fn drop(&mut self) {
        if !self.name.is_empty() {
            let _ = unlinkat(self.parent, &self.name, AtFlags::empty());
        }
    }
}

// Darwin's extended ACL is separate from the POSIX mode. Keep the opaque
// system allocation local to this module and compare its binary external form.
#[cfg(target_os = "macos")]
pub(super) mod acl {
    use super::*;
    use std::{ffi::c_void, os::fd::AsRawFd};
    const EXTENDED: i32 = 0x100;
    unsafe extern "C" {
        fn acl_get_fd_np(fd: i32, kind: i32) -> *mut c_void;
        fn acl_set_fd_np(fd: i32, acl: *mut c_void, kind: i32) -> i32;
        fn acl_free(acl: *mut c_void) -> i32;
        fn acl_size(acl: *mut c_void) -> isize;
        fn acl_copy_ext(dst: *mut c_void, acl: *mut c_void, len: isize) -> isize;
    }
    struct Acl(*mut c_void);
    impl Drop for Acl {
        fn drop(&mut self) {
            unsafe {
                acl_free(self.0);
            }
        }
    }
    fn get(file: &File) -> KResult<Option<Acl>> {
        // SAFETY: fd is borrowed during the call, successful result is owned.
        let ptr = unsafe { acl_get_fd_np(file.as_raw_fd(), EXTENDED) };
        if !ptr.is_null() {
            Ok(Some(Acl(ptr)))
        } else if std::io::Error::last_os_error().kind() == std::io::ErrorKind::NotFound {
            Ok(None)
        } else {
            Err(unsafe_path())
        }
    }
    pub(in crate::oidc::file) fn read(file: &File) -> KResult<Vec<u8>> {
        let Some(acl) = get(file)? else {
            return Ok(vec![]);
        };
        // SAFETY: the ACL remains alive, and the buffer has exactly acl_size bytes.
        unsafe {
            let size = acl_size(acl.0);
            if size <= 0 {
                return Err(unsafe_path());
            }
            let mut data = vec![0; size as usize];
            if acl_copy_ext(data.as_mut_ptr().cast(), acl.0, size) < 0 {
                return Err(unsafe_path());
            }
            Ok(data)
        }
    }
    pub(super) fn apply(original: &File, dest: &File, expected: &[u8]) -> KResult<()> {
        if !expected.is_empty() {
            let acl = get(original)?.ok_or_else(conflict)?;
            // SAFETY: both ACL and fd remain owned throughout the call.
            if unsafe { acl_set_fd_np(dest.as_raw_fd(), acl.0, EXTENDED) } != 0 {
                return Err(unsafe_path());
            }
        }
        Ok(())
    }
}
