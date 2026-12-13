mod exec;
use crate::{policy, Cluster};
pub(crate) use exec::{helper_pulse, helper_read, ExecRequest};
use kubecmdr_core::{AppError, FileEntry, FileKind, FileResult, KResult};
use kubecmdr_core::{FileAction, ObjectRef};
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

pub(crate) const MAX_ENTRIES: usize = 5000;
pub(crate) const LIST_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const PREVIEW_BYTES: usize = 1024 * 1024;

pub(crate) fn validate_path(path: &str) -> KResult<()> {
    if path == "/"
        || path.strip_prefix('/').is_some_and(|rest| {
            !rest.contains('\0') && rest.split('/').all(|part| !matches!(part, "" | "." | ".."))
        })
    {
        Ok(())
    } else {
        Err(AppError::new(
            "filesInvalidPath",
            "files",
            "Invalid container path.",
            false,
        ))
    }
}

fn invalid() -> AppError {
    AppError::new(
        "filesInvalidOutput",
        "files",
        "Invalid response from container.",
        false,
    )
}

fn decimal(field: &str) -> KResult<u64> {
    if !field.as_bytes().iter().all(u8::is_ascii_digit) {
        return Err(invalid());
    }
    field.parse().map_err(|_| invalid())
}

pub(crate) fn listing(parent: &str, data: &[u8], capped: bool) -> KResult<FileResult> {
    validate_path(parent)?;
    let mut partial = capped || data.len() > LIST_BYTES;
    let mut remaining = &data[..data.len().min(LIST_BYTES)];
    let mut entries = Vec::new();
    let mut names = HashSet::new();
    // stat emits four NUL-terminated fields per entry. Only decode complete records.
    'records: while !remaining.is_empty() {
        if entries.len() == MAX_ENTRIES {
            partial = true;
            break;
        }
        let mut fields = [&[][..]; 4];
        for field in &mut fields {
            let Some(end) = remaining.iter().position(|&b| b == 0) else {
                if partial {
                    break 'records;
                }
                return Err(invalid());
            };
            *field = &remaining[..end];
            remaining = &remaining[end + 1..];
        }
        let [mode, size, time, path] = fields.map(str::from_utf8);
        let mode = mode.map_err(|_| invalid())?;
        if mode.starts_with('+') {
            return Err(invalid());
        }
        let kind = match u16::from_str_radix(mode, 16).map_err(|_| invalid())? & 0xf000 {
            0x4000 => FileKind::Directory,
            0x8000 => FileKind::Regular,
            0xa000 => FileKind::Link,
            0x1000 | 0x2000 | 0x6000 | 0xc000 => FileKind::Special,
            _ => return Err(invalid()),
        };
        let path = path.map_err(|_| invalid())?;
        validate_path(path).map_err(|_| invalid())?;
        let (dir, name) = path.rsplit_once('/').ok_or_else(invalid)?;
        if dir != parent.trim_end_matches('/') || name.is_empty() || !names.insert(name) {
            return Err(invalid());
        }
        entries.push(FileEntry {
            name: name.to_owned(),
            kind,
            bytes: decimal(size.map_err(|_| invalid())?)?,
            modified: time
                .map_err(|_| invalid())?
                .parse()
                .map_err(|_| invalid())?,
        });
    }
    Ok(FileResult::Listing { entries, partial })
}

pub(crate) fn preview(data: &[u8]) -> FileResult {
    let truncated = data.len() > PREVIEW_BYTES;
    let bytes = &data[..data.len().min(PREVIEW_BYTES + 1)];
    if bytes.contains(&0) {
        return FileResult::Binary;
    }
    let text = match str::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) if truncated && error.error_len().is_none() => {
            str::from_utf8(&bytes[..error.valid_up_to()]).expect("validated UTF-8 prefix")
        }
        Err(_) => return FileResult::Binary,
    };
    FileResult::Text {
        text: text[..text.floor_char_boundary(PREVIEW_BYTES)].to_owned(),
        truncated,
    }
}

pub(crate) fn usage(data: &[u8]) -> KResult<FileResult> {
    let line = data.strip_suffix(b"\n").ok_or_else(invalid)?;
    let end = line
        .iter()
        .position(|b| matches!(b, b' ' | b'\t'))
        .ok_or_else(invalid)?;
    if line[end..].iter().find(|b| !matches!(b, b' ' | b'\t')) != Some(&b'/') {
        return Err(invalid());
    }
    let kib = decimal(str::from_utf8(&line[..end]).map_err(|_| invalid())?)?;
    Ok(FileResult::Usage { kib })
}

fn error(code: &'static str, message: &'static str) -> AppError {
    AppError::new(code, "files", message, false)
}

fn running<'a>(pod: &'a Value, container: &str) -> KResult<(&'a str, u64)> {
    if pod["kind"] != "Pod" || pod.get("apiVersion").is_some_and(|v| v != "v1") {
        return Err(policy::denied());
    }
    let spec = &pod["spec"];
    if [
        &spec["os"]["name"],
        &spec["nodeSelector"]["kubernetes.io/os"],
    ]
    .into_iter()
    .any(|os| !os.is_null() && os != "linux")
        || spec["securityContext"]["windowsOptions"].is_object()
    {
        return Err(error(
            "filesUnsupportedOS",
            "Files requires a Linux container.",
        ));
    }
    let stopped = || error("filesStopped", "The container is not running.");
    for (definitions, statuses) in [
        ("containers", "containerStatuses"),
        ("initContainers", "initContainerStatuses"),
        ("ephemeralContainers", "ephemeralContainerStatuses"),
    ] {
        if spec[definitions]
            .as_array()
            .is_some_and(|items| items.iter().any(|item| item["name"] == container))
        {
            let status = pod["status"][statuses]
                .as_array()
                .and_then(|items| items.iter().find(|item| item["name"] == container))
                .filter(|s| s["state"]["running"].is_object())
                .ok_or_else(stopped)?;
            return Ok((
                status["containerID"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .ok_or_else(stopped)?,
                status["restartCount"].as_u64().ok_or_else(stopped)?,
            ));
        }
    }
    Err(stopped())
}

impl Cluster {
    pub async fn read_file_action(
        &self,
        object: &ObjectRef,
        container: &str,
        path: &str,
        action: FileAction,
        cancel: CancellationToken,
    ) -> KResult<FileResult> {
        let target = self.target.child_token();
        let operation = async {
            validate_path(path)?;
            let kind = self.selected(object)?;
            policy::pod(&kind, &object.name)?;
            let ns = object.namespace.as_deref().ok_or_else(policy::denied)?;
            if !policy::segment(container) {
                return Err(policy::denied());
            }
            let pod = self.get(&kind, object).await?;
            let identity = running(&pod, container)?;
            let result = exec::run(self, ns, &object.name, container, path, action).await?;
            let current = self.get(&kind, object).await?;
            if running(&current, container)? != identity {
                return Err(error(
                    "filesChanged",
                    "The container changed. Refresh and try again.",
                ));
            }
            Ok(result)
        };
        let limit = if action == FileAction::Usage { 30 } else { 10 };
        let cancelled = || error("filesCancelled", "File operation cancelled.");
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(cancelled()),
            _ = target.cancelled() => Err(cancelled()),
            result = tokio::time::timeout(Duration::from_secs(limit),operation) =>
                result.map_err(|_| error("filesTimeout","File operation timed out."))?,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_names() {
        let data = b"81a4\x0012\x00-5\0/tmp/-a\nb\0";
        let FileResult::Listing { entries, partial } = listing("/tmp", data, false).unwrap() else {
            panic!()
        };
        assert_eq!(entries[0].name, "-a\nb");
        assert_eq!(entries[0].kind, FileKind::Regular);
        assert_eq!((entries[0].bytes, entries[0].modified), (12, -5));
        assert!(!partial);
        assert!(validate_path("/../x").is_err());
        assert!(validate_path("/a\0b").is_err());
        for path in ["", "a", "/a/", "//a", "/./a", "/a//b", "/a/.."] {
            assert!(validate_path(path).is_err());
        }
        assert!(listing("/tmp", &data.repeat(2), false).is_err());
        for name in ["/tmp", "/other/x", "/tmp/sub/x", "/tmp/..", "/tmp//a", "x"] {
            let item = format!("41ed\x000\x000\0{name}\0");
            assert!(listing("/tmp", item.as_bytes(), false).is_err());
        }
        assert!(listing("/", b"41ed\x000\x000\0/\xff\0", true).is_err());
    }

    #[test]
    fn files_caps() {
        let data: String = (0..5001)
            .map(|i| format!("41ed\x000\x000\0/{i}\0"))
            .collect();
        let FileResult::Listing { entries, partial } =
            listing("/", data.as_bytes(), false).unwrap()
        else {
            panic!()
        };
        assert_eq!(entries.len(), 5000);
        assert!(partial);
        assert!(listing("/", b"broken", false).is_err());
        let mut bytes = b"41ed\x000\x000\0/a\0".to_vec();
        bytes.resize(2 * 1024 * 1024, b'a');
        assert!(listing("/", &bytes, false).is_err());
        assert!(
            matches!(listing("/", &bytes, true), Ok(FileResult::Listing { partial: true, entries }) if entries.len() == 1)
        );
        bytes.push(0);
        assert!(
            matches!(listing("/", &bytes, false), Ok(FileResult::Listing { partial: true, entries }) if entries.len() == 1)
        );
        assert!(listing("/", b"zzzz\x000\x000\0/a\0", true).is_err());
    }

    #[test]
    fn files_utf8() {
        let mut bytes = vec![b'a'; 1_048_576];
        assert!(
            matches!(preview(&bytes), FileResult::Text { truncated: false, text } if text.len() == bytes.len())
        );
        bytes.pop();
        bytes.extend_from_slice("€".as_bytes());
        let FileResult::Text { text, truncated } = preview(&bytes) else {
            panic!()
        };
        assert_eq!(text.len(), 1_048_575);
        assert!(truncated);
        assert!(matches!(preview(b"x\0y"), FileResult::Binary));
        assert!(matches!(preview(b"\xff"), FileResult::Binary));
        assert!(matches!(preview(b"\xe2"), FileResult::Binary));
        bytes[1_048_576] = b'x';
        assert!(matches!(preview(&bytes), FileResult::Binary));
        bytes[1_048_576] = 0x82;
        bytes[7] = 0xff;
        assert!(matches!(preview(&bytes), FileResult::Binary));
    }

    #[test]
    fn files_usage() {
        assert_eq!(
            usage(b"42\t/tmp/a\nb\n").unwrap(),
            FileResult::Usage { kib: 42 }
        );
        for data in [
            "",
            "-1 /a\n",
            "18446744073709551616 /a\n",
            "42\n/a\n",
            "42 \n/a\n",
            "42 extra /a\n",
            "2x /a\n",
            "42\t/a",
        ] {
            assert!(usage(data.as_bytes()).is_err());
        }
    }
}
