use super::*;
use crate::oidc::windows::{identity, inspect, no_follow, permissions, Permissions};
use std::{
    ffi::OsStr,
    fs::File,
    io::Read,
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Component, Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::*;

type Snapshot = ((u32, u64), Permissions);

pub(crate) struct SharedFile {
    home: PathBuf,
    pub(super) path: PathBuf,
    pub(super) source: String,
    chain: Vec<Snapshot>,
    original: Snapshot,
    _pins: Vec<File>,
}

fn check_attributes(attributes: u32, directory: bool) -> KResult<()> {
    // A replacement inherits EFS from its directory. Copying a DACL alone
    // would expose an individually encrypted file in a plaintext directory.
    if !directory && attributes & (FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_ENCRYPTED) != 0 {
        return Err(unsafe_path());
    }
    Ok(())
}

#[test]
fn oidc_file_rejects_encrypted_child_of_plaintext_directory() {
    assert!(check_attributes(FILE_ATTRIBUTE_DIRECTORY, true).is_ok());
    assert!(check_attributes(FILE_ATTRIBUTE_ARCHIVE, false).is_ok());
    assert!(check_attributes(FILE_ATTRIBUTE_ARCHIVE | FILE_ATTRIBUTE_ENCRYPTED, false).is_err());
}

fn snapshot(file: &File, directory: bool) -> KResult<Snapshot> {
    let info = inspect(file, directory).map_err(|_| unsafe_path())?;
    check_attributes(info.dwFileAttributes, directory)?;
    Ok((
        identity(&info),
        permissions(file).map_err(|_| unsafe_path())?,
    ))
}

fn pin(path: &Path) -> KResult<File> {
    let mut opts = File::options();
    no_follow(&mut opts);
    opts.read(true).open(path).map_err(|_| unsafe_path())
}

fn directory_id(file: &File) -> KResult<(u32, u64)> {
    Ok(identity(&inspect(file, true).map_err(|_| unsafe_path())?))
}

impl SharedFile {
    pub(crate) fn inspect(home: &Path, path: &Path) -> KResult<Self> {
        let root = home.canonicalize().map_err(|_| unsafe_path())?;
        if path.components().any(|c| matches!(c, Component::ParentDir)) {
            return Err(unsafe_path());
        }
        // Match the registered spelling to the trusted directories by ID.
        // Folding names would also accept distinct case-sensitive siblings.
        let trusted_home = pin(home)?;
        let home_id = directory_id(&trusted_home)?;
        let trusted_kube = pin(&home.join(".kube"))?;
        let expected = [home_id, directory_id(&trusted_kube)?];
        let depth = path.components().count();
        let registered_home = [home, root.as_path()]
            .into_iter()
            .filter_map(|base| {
                path.ancestors()
                    .nth(depth.checked_sub(base.components().count())?)
            })
            .find(|candidate| {
                pin(candidate).and_then(|dir| directory_id(&dir)).ok() == Some(expected[0])
            })
            .ok_or_else(unsafe_path)?;
        let relative = path
            .strip_prefix(registered_home)
            .map_err(|_| unsafe_path())?;
        if relative.components().count() < 2
            || relative
                .components()
                .any(|c| !matches!(c, Component::Normal(name) if !name.encode_wide().any(|u| u == u16::from(b':'))))
        {
            return Err(unsafe_path());
        }
        let mut current = registered_home.to_path_buf();
        let mut pins = Vec::new();
        // An alternate prefix must not introduce a junction above home.
        let ancestors: Vec<_> = registered_home
            .ancestors()
            .skip(1)
            .take_while(|p| p.parent().is_some() && !home.starts_with(p) && !root.starts_with(p))
            .collect();
        for ancestor in ancestors.into_iter().rev() {
            let dir = pin(ancestor)?;
            directory_id(&dir)?;
            pins.push(dir);
        }
        let mut chain = Vec::new();
        for part in std::iter::once(None).chain(relative.parent().unwrap().iter().map(Some)) {
            if let Some(part) = part {
                current.push(part)
            }
            let dir = pin(&current)?;
            let entry = snapshot(&dir, true)?;
            if expected.get(chain.len()).is_some_and(|id| *id != entry.0) {
                return Err(unsafe_path());
            }
            chain.push(entry);
            pins.push(dir);
        }
        // Only directories deny deletion. The original handle keeps its
        // ID alive but allows external editor saves during a network call.
        let mut file = File::options()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| unsafe_path())?;
        let original = snapshot(&file, false)?;
        let mut source = String::new();
        file.read_to_string(&mut source)
            .map_err(|_| unsafe_path())?;
        pins.push(file);
        let path = path.canonicalize().map_err(|_| unsafe_path())?;
        let resolved_parent = pin(path.parent().ok_or_else(unsafe_path)?)?;
        if directory_id(&resolved_parent)? != chain.last().unwrap().0 {
            return Err(unsafe_path());
        }
        Ok(Self {
            home: home.into(),
            path,
            source,
            chain,
            original,
            _pins: pins,
        })
    }

    pub(in crate::oidc) fn directories(&self) -> &[Snapshot] {
        &self.chain
    }

    pub(super) fn check_snapshot(&self, b: &OidcBinding) -> KResult<()> {
        let now = Self::inspect(&self.home, &b.registered_path)?;
        if now.path != self.path
            || now.chain != self.chain
            || now.original != self.original
            || now.source != self.source
        {
            return Err(conflict());
        }
        Ok(())
    }

    pub(super) fn temporary(&self, b: &OidcBinding) -> KResult<Temporary<'_>> {
        self.check_snapshot(b)?;
        use ring::rand::{SecureRandom, SystemRandom};
        let mut random = [0; 16];
        SystemRandom::new()
            .fill(&mut random)
            .map_err(|_| unsafe_path())?;
        let name = format!(".kubecraft-{:032x}", u128::from_be_bytes(random));
        // Inherit only from the inspected parent. Hold exclusive access
        // from creation through rename, including all cleanup paths.
        let file = File::options()
            .create_new(true)
            .write(true)
            .access_mode(FILE_GENERIC_READ | FILE_GENERIC_WRITE | WRITE_DAC | DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .share_mode(0)
            .open(self.path.with_file_name(name))
            .map_err(|_| unsafe_path())?;
        let temp = Temporary {
            file,
            target: self,
            committed: false,
        };
        if snapshot(&temp.file, false)?.1 != self.original.1 {
            self.original
                .1
                .apply(&temp.file)
                .map_err(|_| unsafe_path())?;
            self.permissions(&temp.file)?;
        }
        Ok(temp)
    }

    pub(super) fn permissions(&self, file: &File) -> KResult<()> {
        if snapshot(file, false)?.1 != self.original.1 {
            return Err(unsafe_path());
        }
        Ok(())
    }
}

pub(super) struct Temporary<'a> {
    pub(super) file: File,
    target: &'a SharedFile,
    committed: bool,
}
impl Temporary<'_> {
    pub(super) fn commit(mut self, _dest: &OsStr) -> KResult<()> {
        #[cfg(test)]
        if FAIL_RENAME.replace(false) {
            return Err(unsafe_path());
        }
        self.target.permissions(&self.file)?;
        let name: Vec<u16> = self.target.path.as_os_str().encode_wide().collect();
        let bytes = std::mem::size_of_val(name.as_slice());
        let size = std::mem::size_of::<FILE_RENAME_INFO>() + bytes;
        let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let info = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        // Allow already open readers of the old generation to finish.
        const REPLACE_IF_EXISTS: u32 = 1;
        const POSIX_SEMANTICS: u32 = 2;
        // SAFETY: word-aligned, zeroed storage covers the header and
        // variable-length UTF-16 name through the synchronous rename.
        unsafe {
            (*info).Anonymous.Flags = REPLACE_IF_EXISTS | POSIX_SEMANTICS;
            (*info).FileNameLength = bytes as u32;
            std::ptr::copy_nonoverlapping(
                name.as_ptr(),
                std::ptr::addr_of_mut!((*info).FileName).cast(),
                name.len(),
            );
            if SetFileInformationByHandle(
                self.file.as_raw_handle(),
                FileRenameInfoEx,
                info.cast(),
                size as u32,
            ) == 0
            {
                return Err(unsafe_path());
            }
        }
        self.committed = true;
        Ok(())
    }
}
impl Drop for Temporary<'_> {
    fn drop(&mut self) {
        if !self.committed {
            let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
            // SAFETY: only delete our own still-open temporary file.
            unsafe {
                SetFileInformationByHandle(
                    self.file.as_raw_handle(),
                    FileDispositionInfo,
                    std::ptr::from_ref(&disposition).cast(),
                    std::mem::size_of_val(&disposition) as u32,
                );
            }
        }
    }
}
