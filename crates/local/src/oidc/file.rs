use super::{store::Grant, OidcBinding};
use kubecmdr_core::{AppError, KResult};
use rustix::fs::{openat, renameat, unlinkat, AtFlags, Mode, OFlags};
use serde_yaml_ng::Value;
use std::{
    fs::{File, Metadata},
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};
use yaml_rust2::{
    parser::{Event, Parser},
    scanner::{Marker, TScalarStyle},
};

fn unsafe_path() -> AppError {
    AppError::new(
        "oidcUnsafeFile",
        "credentials",
        "Cannot safely share this kubeconfig. Check its location, links and permissions.",
        false,
    )
}

fn unsupported() -> AppError {
    AppError::new(
        "oidcUnsupportedEdit",
        "credentials",
        "This YAML layout cannot be edited safely. Renew externally or select private storage.",
        false,
    )
}

pub(super) fn conflict() -> AppError {
    AppError::new(
        "oidcFileChanged",
        "credentials",
        "Kubeconfig or storage settings changed. Reload before saving.",
        true,
    )
}

fn safe_file(meta: &Metadata, owner: u32) -> bool {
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
    path: PathBuf,
    chain: Vec<Identity>,
    parent: File,
    original: File,
    meta: Metadata,
    acl: Vec<u8>,
    source: String,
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

    pub(super) fn directories(&self) -> &[Identity] {
        &self.chain
    }

    pub(super) fn check_layout(&self, b: &OidcBinding) -> KResult<()> {
        self.check_binding(b)?;
        for (id, refresh) in [(Some("probe"), None), (None, Some("probe"))] {
            edit(
                &self.source,
                b,
                &Grant {
                    id: id.map(String::from),
                    refresh: refresh.map(String::from),
                    ..Default::default()
                },
            )?;
        }
        Ok(())
    }

    pub(super) fn preflight(&self, b: &OidcBinding) -> KResult<()> {
        self.check_layout(b)?;
        let temp = self.temporary(b)?;
        self.permissions(&temp.file)
    }

    fn check_binding(&self, b: &OidcBinding) -> KResult<()> {
        if self.path != b.key.path
            || OidcBinding::read(&b.registered_path, &b.context)?.as_ref() != Some(b)
        {
            return Err(conflict());
        }
        Ok(())
    }

    fn permissions(&self, file: &File) -> KResult<()> {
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

    pub(crate) fn replace(&self, b: &OidcBinding, grant: &Grant) -> KResult<()> {
        self.check_binding(b)?;
        let data = edit(&self.source, b, grant)?;
        let mut temp = self.temporary(b)?;
        temp.file
            .write_all(data.as_bytes())
            .map_err(|_| unsafe_path())?;
        self.permissions(&temp.file)?;
        temp.file.sync_all().map_err(|_| unsafe_path())?;

        self.check_snapshot(b)?;
        temp.commit(self.path.file_name().unwrap())
    }

    fn temporary(&self, b: &OidcBinding) -> KResult<Temporary<'_>> {
        // A pinned parent may have moved outside .kube since inspection.
        self.check_snapshot(b)?;
        Temporary::new(&self.parent)
    }

    fn check_snapshot(&self, b: &OidcBinding) -> KResult<()> {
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

#[cfg(test)]
thread_local! { static FAIL_RENAME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

struct Temporary<'a> {
    parent: &'a File,
    file: File,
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
    fn commit(mut self, dest: &std::ffi::OsStr) -> KResult<()> {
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
mod acl {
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
    pub(super) fn read(file: &File) -> KResult<Vec<u8>> {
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

struct Field {
    key: String,
    start: Marker,
    value: Marker,
    style: TScalarStyle,
    text: String,
}

type Stream<'a> = Parser<std::str::Chars<'a>>;
fn next(p: &mut Stream<'_>) -> KResult<(Event, Marker)> {
    p.next_token().map_err(|_| unsupported())
}

// Follow the semantic path by mapping key and sequence index. Reject
// anchors, aliases and explicit tags, including those outside the edit.
fn scan(
    p: &mut Stream<'_>,
    path: Option<&[&str]>,
    fields: &mut Vec<Field>,
    depth: u8,
) -> KResult<()> {
    let depth = depth.checked_sub(1).ok_or_else(unsupported)?;
    let child = |key: &str| {
        path.and_then(|s| s.split_first())
            .and_then(|(name, tail)| (*name == key).then_some(tail))
    };
    match next(p)?.0 {
        Event::MappingStart(0, None) => loop {
            let (event, start) = next(p)?;
            if event == Event::MappingEnd {
                break;
            }
            let Event::Scalar(key, _, 0, None) = event else {
                return Err(unsupported());
            };
            if path == Some(&[]) {
                let (event, value) = next(p)?;
                let Event::Scalar(text, style, 0, None) = event else {
                    return Err(unsupported());
                };
                fields.push(Field {
                    key,
                    start,
                    value,
                    style,
                    text,
                });
            } else {
                scan(p, child(&key), fields, depth)?;
            }
        },
        Event::SequenceStart(0, None) => {
            let mut i = 0;
            while p.peek().map_err(|_| unsupported())?.0 != Event::SequenceEnd {
                scan(p, child(&i.to_string()), fields, depth)?;
                i += 1;
            }
            next(p)?;
        }
        Event::Scalar(_, _, 0, None) => {}
        _ => return Err(unsupported()),
    }
    Ok(())
}

fn edit(source: &str, b: &OidcBinding, grant: &Grant) -> KResult<String> {
    let mut expected: Value = serde_yaml_ng::from_str(source).map_err(|_| unsupported())?;
    let users = expected
        .get_mut("users")
        .and_then(Value::as_sequence_mut)
        .ok_or_else(unsupported)?;
    let index = users
        .iter()
        .position(|u| u["name"].as_str() == Some(&b.key.user))
        .ok_or_else(unsupported)?;
    let config = users[index]
        .get_mut("user")
        .and_then(|u| u.get_mut("auth-provider"))
        .and_then(|p| p.get_mut("config"))
        .and_then(Value::as_mapping_mut)
        .ok_or_else(unsupported)?;
    let mut parser = Parser::new_from_str(source);
    if next(&mut parser)?.0 != Event::StreamStart || next(&mut parser)?.0 != Event::DocumentStart {
        return Err(unsupported());
    }
    let mut fields = Vec::new();
    scan(
        &mut parser,
        Some(&[
            "users",
            &index.to_string(),
            "user",
            "auth-provider",
            "config",
        ]),
        &mut fields,
        100,
    )?;
    if next(&mut parser)?.0 != Event::DocumentEnd
        || next(&mut parser)?.0 != Event::StreamEnd
        || fields.is_empty()
    {
        return Err(unsupported());
    }
    let mut lines: Vec<String> = source.split_inclusive('\n').map(String::from).collect();
    let newline = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let indent = " ".repeat(fields[0].start.col());
    let insert = fields[0].start.line() - 1;
    let mut additions = String::new();
    for field in &fields {
        let line = lines.get(field.start.line() - 1).ok_or_else(unsupported)?;
        if field.start.col() != indent.len()
            || !line.starts_with(&indent)
            || field.start.line() != field.value.line()
            || !matches!(
                field.style,
                TScalarStyle::Plain | TScalarStyle::SingleQuoted | TScalarStyle::DoubleQuoted
            )
        {
            return Err(unsupported());
        }
    }
    for (name, token) in [("id-token", &grant.id), ("refresh-token", &grant.refresh)] {
        let quoted = token
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| unsupported())?;
        if let Some(token) = token {
            config.insert(Value::from(name), Value::String(token.clone()));
        } else {
            config.remove(name);
        }
        let Some(field) = fields.iter().find(|f| f.key == name) else {
            if let Some(value) = quoted {
                additions.push_str(&format!("{indent}{name}: {value}{newline}"));
            }
            continue;
        };
        let line = &mut lines[field.start.line() - 1];
        // Columns count Unicode scalar values. Only accept one-line scalars,
        // ending before whitespace and a trailing YAML comment or EOL.
        let start = line
            .char_indices()
            .nth(field.value.col())
            .map(|(i, _)| i)
            .ok_or_else(unsupported)?;
        let tail = &line[start..];
        let raw = match field.style {
            TScalarStyle::Plain => tail.get(..field.text.len()).filter(|s| *s == field.text),
            TScalarStyle::SingleQuoted | TScalarStyle::DoubleQuoted => {
                let mut chars = tail.char_indices().peekable();
                let quote = chars.next().ok_or_else(unsupported)?.1;
                let mut result = None;
                while let Some((i, c)) = chars.next() {
                    if c == '\\' && quote == '"' {
                        chars.next();
                        continue;
                    }
                    if c == quote {
                        if quote == '\'' && chars.peek().is_some_and(|(_, next)| *next == quote) {
                            chars.next();
                            continue;
                        }
                        result = tail.get(..=i);
                        break;
                    }
                }
                result
            }
            _ => None,
        }
        .ok_or_else(unsupported)?;
        let end = start + raw.len();
        let suffix = line[end..].trim_start();
        if !suffix.is_empty() && !suffix.starts_with('#') {
            return Err(unsupported());
        }
        match (token, quoted) {
            (Some(value), Some(quoted)) => {
                let value = if field.style == TScalarStyle::SingleQuoted
                    && !value.chars().any(char::is_control)
                {
                    format!("'{}'", value.replace('\'', "''"))
                } else {
                    quoted
                };
                line.replace_range(start..end, &value);
            }
            _ if suffix.is_empty() => line.clear(),
            _ => line.replace_range(indent.len()..end, ""),
        }
    }
    lines[insert].insert_str(0, &additions);
    let output = lines.concat();
    let actual: Value = serde_yaml_ng::from_str(&output).map_err(|_| unsupported())?;
    if actual != expected {
        return Err(unsupported());
    }
    Ok(output)
}
#[cfg(test)]
mod tests {
    use super::super::store::{tests::Fake, Store};
    use super::*;
    use crate::Profile;
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
        sync::Arc,
    };

    const SOURCE: &str = "# α 漢 🪴
contexts:
- {name: ctx, context: {cluster: a, user: u}}
clusters:
- {name: a, cluster: {server: https://a.invalid}}
users:
- name: other
  user: {token: untouched}
- name: u
  user:
    auth-provider:
      name: oidc
      config:
        idp-issuer-url: https://issuer.invalid
        client-id: test";
    fn setup(extra: &str) -> (tempfile::TempDir, PathBuf, OidcBinding) {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".kube/nested/config");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, format!("{SOURCE}{extra}").replace('\n', "\r\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let b = OidcBinding::read(&path, "ctx").unwrap().unwrap();
        (home, path, b)
    }
    fn pair() -> Grant {
        Grant {
            id: Some("new-id".into()),
            refresh: Some("new-refresh".into()),
            ..Default::default()
        }
    }

    #[test]
    fn oidc_file_preserves_comments_unicode_crlf_quotes_mode_and_acl() {
        let (home, path, b) =
            setup("\n        id-token: 'old' # note\n        refresh-token: \"old\"\n");
        #[cfg(target_os = "macos")]
        assert!(std::process::Command::new("chmod")
            .args(["+a", "everyone deny execute"])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let before = File::open(&path).unwrap();
        let original = fs::read_to_string(&path).unwrap();
        SharedFile::inspect(home.path(), &path)
            .unwrap()
            .replace(&b, &pair())
            .unwrap();
        let after = File::open(&path).unwrap();
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            original
                .replace("'old'", "'new-id'")
                .replace("\"old\"", "\"new-refresh\"")
        );
        assert_eq!(
            before.metadata().unwrap().mode(),
            after.metadata().unwrap().mode()
        );
        assert_eq!(acl::read(&before).unwrap(), acl::read(&after).unwrap());
    }
    #[test]
    fn oidc_file_add_remove_and_retain_comments() {
        let (home, path, b) = setup("");
        SharedFile::inspect(home.path(), &path)
            .unwrap()
            .replace(&b, &pair())
            .unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            text.contains("        id-token: \"new-id\"\r\n        refresh-token: \"new-refresh\"")
        );
        let (home, path, b) = setup("\n        refresh-token: obsolete # keep\n");
        let grant = Grant {
            refresh: None,
            ..pair()
        };
        SharedFile::inspect(home.path(), &path)
            .unwrap()
            .replace(&b, &grant)
            .unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(
            text.contains("# keep")
                && !text.contains("obsolete")
                && !text.contains("refresh-token")
        );
    }
    #[test]
    fn oidc_file_reject_aliases_links_owner_and_lookalike() {
        let (home, path, b) =
            setup("\n        refresh-token: &value old\n        id-token: *value");
        assert!(SharedFile::inspect(home.path(), &path)
            .and_then(|f| f.replace(&b, &pair()))
            .is_err());
        let lookalike = home.path().join(".kube-backup/config");
        fs::create_dir_all(lookalike.parent().unwrap()).unwrap();
        fs::copy(&path, &lookalike).unwrap();
        assert!(SharedFile::inspect(home.path(), &lookalike).is_err());
        let (home, path, _) = setup("");
        let link = path.with_file_name("link");
        symlink(&path, &link).unwrap();
        assert!(SharedFile::inspect(home.path(), &link).is_err());
        let dir = home.path().join(".kube/link");
        symlink(path.parent().unwrap(), &dir).unwrap();
        assert!(SharedFile::inspect(home.path(), &dir.join("config")).is_err());
        let meta = fs::metadata(&path).unwrap();
        assert!(!safe_file(&meta, meta.uid() + 1));
        fs::hard_link(&path, path.with_file_name("hard")).unwrap();
        assert!(SharedFile::inspect(home.path(), &path).is_err());
    }
    #[test]
    fn oidc_file_edit_inode_parent_and_failed_rename() {
        for case in 0..4 {
            let (home, path, b) = setup("");
            let f = SharedFile::inspect(home.path(), &path).unwrap();
            let original = fs::read_to_string(&path).unwrap();
            match case {
                0 => fs::write(&path, format!("{original} # editor")).unwrap(),
                1 => {
                    fs::rename(&path, home.path().join("old")).unwrap();
                    fs::write(&path, &original).unwrap();
                }
                2 => {
                    let dir = path.parent().unwrap();
                    fs::rename(dir, home.path().join("old")).unwrap();
                    fs::create_dir(dir).unwrap();
                    fs::rename(home.path().join("old/config"), &path).unwrap();
                    // Creating and unlinking even a short-lived temp changes
                    // the moved directory's mtime. Backdate to avoid clock granularity.
                    File::open(home.path().join("old"))
                        .unwrap()
                        .set_modified(std::time::UNIX_EPOCH)
                        .unwrap();
                }
                _ => FAIL_RENAME.set(true),
            }
            let editor = fs::read(&path).unwrap();
            assert!(f.replace(&b, &pair()).is_err());
            if case == 2 {
                let moved = home.path().join("old");
                let modified = || fs::metadata(&moved).unwrap().modified().unwrap();
                assert_eq!(modified(), std::time::UNIX_EPOCH);
                assert!(f.preflight(&b).is_err());
                assert_eq!(modified(), std::time::UNIX_EPOCH);
            }
            assert_eq!(editor, fs::read(&path).unwrap());
            assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
        }
    }
    #[test]
    fn oidc_file_lock_revoked_consent_and_directory_after_opt_in() {
        let (home, path, b) = setup("");
        let keys = Arc::new(Fake::default());
        let desk = Store::new(Profile::Desktop, home.path(), keys.clone());
        let web = Store::new(Profile::LocalServer, home.path(), keys);
        desk.set(&b.key.path, 0, true).unwrap();
        let locked = desk.lock(&b.key.path).unwrap();
        assert!(web.try_lock(&b.key.path).unwrap().is_none());
        let plan = locked.preflight(&b).unwrap();
        desk.set(&b.key.path, 1, false).unwrap();
        assert!(locked.persist(&b, &pair(), &plan).is_err());
        drop(locked);
        assert!(web.try_lock(&b.key.path).unwrap().is_some());
        desk.set(&b.key.path, 2, true).unwrap();
        let dir = path.parent().unwrap();
        fs::rename(dir, home.path().join("old")).unwrap();
        fs::create_dir(dir).unwrap();
        fs::rename(home.path().join("old/config"), &path).unwrap();
        assert!(desk.persist(&b, &pair()).is_err());
        assert!(!fs::read_to_string(&path).unwrap().contains("new-id"));
    }
    #[test]
    fn oidc_file_shared_recovery_replaces_private_grant() {
        let (home, path, b) = setup("\n        id-token: old");
        let keys = Arc::new(Fake::default());
        let store = Store::new(Profile::Desktop, home.path(), keys.clone());
        store.persist(&b, &pair()).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("new-id"));
        store.set(&b.key.path, 0, true).unwrap();
        store
            .persist(
                &b,
                &Grant {
                    id: None,
                    recovery: true,
                    ..pair()
                },
            )
            .unwrap();
        let next = OidcBinding::read(&path, "ctx").unwrap().unwrap();
        assert_eq!(next.refresh_token, pair().refresh);
        assert!(next.id_token.is_none());
        assert!(store.load(&next).unwrap().recovery);
        assert!(keys
            .items
            .lock()
            .unwrap()
            .values()
            .all(|v| !String::from_utf8_lossy(v).contains("new-")));
    }

    #[test]
    fn oidc_file_keychain_failure_before_and_after_rename() {
        let (home, path, b) = setup("\n        id-token: old");
        let keys = Arc::new(Fake::default());
        let open = || Store::new(Profile::Desktop, home.path(), keys.clone());
        open().set(&b.key.path, 0, true).unwrap();
        let recovery = Grant {
            id: None,
            recovery: true,
            ..pair()
        };
        for writes in [0, 1] {
            *keys.fail_after.lock().unwrap() = Some(writes);
            assert!(open().persist(&b, &recovery).is_err());
            let next = OidcBinding::read(&path, "ctx").unwrap().unwrap();
            assert_eq!(next.id_token.is_none(), writes == 1);
        }
        *keys.fail_after.lock().unwrap() = None;
        let next = OidcBinding::read(&path, "ctx").unwrap().unwrap();
        assert!(open().load(&next).unwrap().recovery);
        let locked = open().lock(&next.key.path).unwrap();
        let plan = locked.preflight(&next).unwrap();
        locked
            .persist_login(
                &next,
                &Grant {
                    refresh: None,
                    ..pair()
                },
                &plan,
            )
            .unwrap();
        let after = OidcBinding::read(&path, "ctx").unwrap().unwrap();
        let login = locked.load(&after).unwrap();
        assert!(!login.recovery && login.refresh.is_none());
        assert_eq!(login.id, pair().id);
    }

    #[test]
    fn oidc_file_registered_symlink_and_alias_rejected_before_exchange() {
        let (home, path, b) = setup("");
        let store = Store::new(Profile::Desktop, home.path(), Arc::new(Fake::default()));
        let link = path.with_file_name("link");
        symlink(&path, &link).unwrap();
        store.set(&b.key.path, 0, true).unwrap();
        let locked = store.lock(&b.key.path).unwrap();
        let via_link = OidcBinding::read(&link, "ctx").unwrap().unwrap();
        assert!(locked.preflight(&via_link).is_err());
        fs::write(
            &path,
            format!("{SOURCE}\n        refresh-token: &value old\n        id-token: *value"),
        )
        .unwrap();
        let alias = OidcBinding::read(&path, "ctx").unwrap().unwrap();
        assert!(locked.preflight(&alias).is_err());
    }
}
