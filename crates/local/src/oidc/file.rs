use super::{store::Grant, OidcBinding};
use kubecmdr_core::{AppError, KResult};
use serde_yaml_ng::Value;
use std::io::Write;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) use macos::SharedFile;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::SharedFile;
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

impl SharedFile {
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
}
#[cfg(test)]
thread_local! { static FAIL_RENAME: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }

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
    use std::{fs, path::PathBuf, sync::Arc};
    #[cfg(target_os = "macos")]
    use {
        super::macos::{acl, safe_file},
        std::{
            fs::File,
            os::unix::fs::{symlink, MetadataExt, PermissionsExt},
        },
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
        #[cfg(windows)]
        crate::oidc::windows::protected_dir(home.path(), path.parent().unwrap()).unwrap();
        #[cfg(target_os = "macos")]
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, format!("{SOURCE}{extra}").replace('\n', "\r\n")).unwrap();
        #[cfg(target_os = "macos")]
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
        #[cfg(windows)]
        let before = {
            use crate::oidc::windows::permissions;
            // setup creates a user-only parent. Protect its inherited grant
            // so replacing with a default sibling would change the DACL.
            assert!(std::process::Command::new("icacls")
                .arg(&path)
                .arg("/inheritance:d")
                .status()
                .unwrap()
                .success());
            let acl = permissions(&fs::File::open(&path).unwrap()).unwrap();
            let sibling = tempfile::tempfile_in(path.parent().unwrap()).unwrap();
            assert!(acl != permissions(&sibling).unwrap());
            acl
        };
        #[cfg(target_os = "macos")]
        let before = File::open(&path).unwrap();
        let original = fs::read_to_string(&path).unwrap();
        SharedFile::inspect(home.path(), &path)
            .unwrap()
            .replace(&b, &pair())
            .unwrap();
        #[cfg(target_os = "macos")]
        let after = File::open(&path).unwrap();
        #[cfg(windows)]
        assert!(
            before == crate::oidc::windows::permissions(&fs::File::open(&path).unwrap()).unwrap()
        );
        assert_eq!(
            fs::read_to_string(path).unwrap(),
            original
                .replace("'old'", "'new-id'")
                .replace("\"old\"", "\"new-refresh\"")
        );
        #[cfg(target_os = "macos")]
        assert_eq!(
            before.metadata().unwrap().mode(),
            after.metadata().unwrap().mode()
        );
        #[cfg(target_os = "macos")]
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
        #[cfg(target_os = "macos")]
        {
            let link = path.with_file_name("link");
            symlink(&path, &link).unwrap();
            assert!(SharedFile::inspect(home.path(), &link).is_err());
            let dir = home.path().join(".kube/link");
            symlink(path.parent().unwrap(), &dir).unwrap();
            assert!(SharedFile::inspect(home.path(), &dir.join("config")).is_err());
            let meta = fs::metadata(&path).unwrap();
            assert!(!safe_file(&meta, meta.uid() + 1));
        }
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
                #[cfg(windows)]
                2 => {
                    fs::hard_link(&path, home.path().join("hard")).unwrap();
                }
                #[cfg(target_os = "macos")]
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
            #[cfg(target_os = "macos")]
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
        drop(plan);
        #[cfg(target_os = "macos")]
        let _inherited_descriptor = locked.duplicate_lock_for_test();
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
    #[cfg(target_os = "macos")]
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
    #[test]
    fn oidc_file_sharing_requires_current_consent_and_serializes_profiles() {
        let (home, path, b) = setup("");
        let keys = Arc::new(Fake::default());
        let desk = Store::new(Profile::Desktop, home.path(), keys.clone());
        let web = Store::new(Profile::LocalServer, home.path(), keys);
        let before = fs::read(&path).unwrap();
        assert_eq!(desk.preference(&b.key.path).unwrap(), (false, 0));
        desk.set(&b.key.path, 0, true).unwrap();
        assert!(desk.set(&b.key.path, 0, false).is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        let lock = desk.lock(&b.key.path).unwrap();
        let plan = lock.preflight(&b).unwrap();
        lock.persist(&b, &pair(), &plan).unwrap();
        assert!(web.try_lock(&b.key.path).unwrap().is_none());
        let edited = fs::read_to_string(&path).unwrap();
        assert!(edited.contains("user: {token: untouched}"));
        assert!(edited.contains("new-id"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a disposable Windows profile with EFS enabled and an existing certificate"]
    fn oidc_file_windows_rejects_individual_efs_encryption() {
        use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
        use windows_sys::Win32::Storage::FileSystem::{EncryptFileW, FILE_ATTRIBUTE_ENCRYPTED};
        let (home, path, b) = setup("");
        let original = fs::read(&path).unwrap();
        let parent = path.parent().unwrap();
        let encrypted = |p: &std::path::Path| {
            fs::metadata(p).unwrap().file_attributes() & FILE_ATTRIBUTE_ENCRYPTED != 0
        };
        assert!(SharedFile::inspect(home.path(), &path).is_ok());
        let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: the terminated path to the synthetic file outlives the call.
        assert_ne!(
            unsafe { EncryptFileW(wide.as_ptr()) },
            0,
            "{}",
            std::io::Error::last_os_error()
        );
        assert!(!encrypted(parent) && encrypted(&path));
        assert!(SharedFile::inspect(home.path(), &path).is_err());
        let store = Store::new(Profile::Desktop, home.path(), Arc::new(Fake::default()));
        assert!(store.set(&b.key.path, 0, true).is_err());
        assert_eq!(store.preference(&b.key.path).unwrap(), (false, 0));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert!(encrypted(&path));
        assert_eq!(fs::read_dir(parent).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn oidc_file_windows_shares_through_home_and_kube_case_aliases() {
        let (temp, path, _) = setup("");
        let home = temp.path().join("Alice");
        fs::create_dir(&home).unwrap();
        fs::rename(temp.path().join(".kube"), home.join(".kube")).unwrap();
        let path = home.join(path.strip_prefix(temp.path()).unwrap());
        let alias = temp.path().join("ALICE/.KUBE/nested/config");
        let store = Store::new(Profile::Desktop, &home, Arc::new(Fake::default()));
        store.set(&path.canonicalize().unwrap(), 0, true).unwrap();
        for (registered, id) in [(&alias, "first"), (&path, "second")] {
            let b = OidcBinding::read(registered, "ctx").unwrap().unwrap();
            let lock = store.lock(&b.key.path).unwrap();
            let plan = lock.preflight(&b).unwrap();
            let grant = Grant {
                id: Some(id.into()),
                ..pair()
            };
            lock.persist(&b, &grant, &plan).unwrap();
            assert!(fs::read_to_string(&path).unwrap().contains(id));
        }
        let traversal = home.join(".kube/nested/../nested/config");
        assert!(SharedFile::inspect(&home, &traversal).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn oidc_file_windows_aliases_junction_acl_and_pinned_parent() {
        use std::process::Command;
        let (home, path, _) = setup("");
        let name = path.with_file_name("Żółć");
        fs::copy(&path, &name).unwrap();
        let alias = name.with_file_name("ŻÓŁĆ");
        let store = Store::new(Profile::Desktop, home.path(), Arc::new(Fake::default()));
        use crate::oidc::windows::lock_key;
        assert_eq!(lock_key(&name).unwrap(), lock_key(&alias).unwrap());
        assert_ne!(lock_key(&name).unwrap(), lock_key(&path).unwrap());
        let _lock = store.lock(&name).unwrap();
        assert!(store.try_lock(&alias).unwrap().is_none());
        assert!(store.try_lock(&path).unwrap().is_some());
        let dir = path.parent().unwrap();
        let junction = home.path().join(".kube/junction");
        assert!(Command::new("cmd")
            // mklink treats forward slashes in path arguments as switches.
            .current_dir(home.path().join(".kube"))
            .args(["/d", "/c", "mklink", "/J", "junction", "nested"])
            .status()
            .unwrap()
            .success());
        let junction = junction.join("config");
        assert_eq!(
            junction.canonicalize().unwrap(),
            path.canonicalize().unwrap()
        );
        assert!(SharedFile::inspect(home.path(), &junction).is_err());
        let b = OidcBinding::read(&path, "ctx").unwrap().unwrap();
        let file = SharedFile::inspect(home.path(), &path).unwrap();
        assert!(fs::rename(dir, home.path().join("old")).is_err());
        assert!(Command::new("icacls")
            .arg(&path)
            .args(["/inheritance:d"])
            .status()
            .unwrap()
            .success());
        assert!(file.replace(&b, &pair()).is_err());
        assert!(!fs::read_to_string(&path).unwrap().contains("new-id"));
        assert!(Command::new("icacls")
            .arg(&path)
            .args(["/grant", "*S-1-1-0:M"])
            .status()
            .unwrap()
            .success());
        assert!(SharedFile::inspect(home.path(), &path).is_err());
    }
}
