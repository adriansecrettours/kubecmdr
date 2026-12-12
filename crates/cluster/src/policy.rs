use kubecmdr_core::{AppError, KResult, Kind};
use url::form_urlencoded::Serializer;

pub(crate) fn denied() -> AppError {
    AppError::new(
        "invalidResource",
        "kubernetes",
        "Invalid resource or namespace.",
        false,
    )
}

pub(crate) use kubecmdr_core::valid_resource_name as segment;

pub(crate) fn pod(kind: &Kind, name: &str) -> KResult<()> {
    pod_kind(kind)?;
    segment(name).then_some(()).ok_or_else(denied)
}

pub(crate) fn pod_kind(kind: &Kind) -> KResult<()> {
    if kind.group.is_empty()
        && kind.version == "v1"
        && kind.kind == "Pod"
        && kind.plural == "pods"
        && kind.namespaced
    {
        Ok(())
    } else {
        Err(denied())
    }
}

pub(crate) fn prefix(group: &str, version: &str) -> KResult<String> {
    if group.is_empty() && version == "v1" {
        Ok("/api/v1".into())
    } else if segment(group) && segment(version) {
        Ok(format!("/apis/{group}/{version}"))
    } else {
        Err(denied())
    }
}

pub(crate) fn collection(kind: &Kind, namespace: Option<&str>) -> KResult<String> {
    if kind.group.is_empty() && (kind.plural == "secrets" || kind.kind == "Secret") {
        return Err(denied());
    }
    collection_path(kind, namespace)
}

pub(crate) fn stream_collection(kind: &Kind, namespace: Option<&str>) -> KResult<String> {
    if crate::secrets::is_secret(kind) {
        collection_path(kind, namespace)
    } else {
        collection(kind, namespace)
    }
}

fn collection_path(kind: &Kind, namespace: Option<&str>) -> KResult<String> {
    if !segment(&kind.plural) {
        return Err(denied());
    }
    let mut path = prefix(&kind.group, &kind.version)?;
    if let Some(ns) = namespace {
        if !kind.namespaced || !segment(ns) || ns.contains('.') || ns.len() > 63 {
            return Err(denied());
        }
        path.push_str(&format!("/namespaces/{ns}"));
    }
    Ok(format!("{path}/{}", kind.plural))
}

// A closed set of operations. No caller-supplied method, URL or raw query.
pub(crate) enum Read<'a> {
    Secret(&'a Kind, &'a str, &'a str),
    Object(&'a Kind, Option<&'a str>, &'a str),
    Events(Option<&'a str>, &'a str),
    Logs(&'a Kind, &'a str, &'a str, &'a str, bool, bool),
    Groups,
    Resources(&'a str, &'a str),
    ApiService(&'a str, &'a str),
    List(&'a Kind, Option<&'a str>, &'a str),
    StreamList(&'a Kind, Option<&'a str>, &'a str),
    Watch(&'a Kind, Option<&'a str>, &'a str),
}
impl Read<'_> {
    pub(crate) fn path(&self) -> KResult<String> {
        let mut query = Serializer::new(String::new());
        let base = match *self {
            Self::Secret(kind, ns, name) => {
                if !crate::secrets::is_secret(kind) || !segment(name) {
                    return Err(denied());
                }
                return Ok(format!("{}/{name}", stream_collection(kind, Some(ns))?));
            }
            Self::Object(kind, ns, name) => {
                if kind.namespaced != ns.is_some()
                    || name.is_empty()
                    || matches!(name, "." | "..")
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
                {
                    return Err(denied());
                }
                return Ok(format!("{}/{name}", collection(kind, ns)?));
            }
            Self::Events(ns, uid) => {
                if uid.is_empty() || !uid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                    return Err(denied());
                }
                query.append_pair("fieldSelector", &format!("involvedObject.uid={uid}"));
                match ns {
                    Some(ns) if segment(ns) && !ns.contains('.') && ns.len() <= 63 => {
                        format!("/api/v1/namespaces/{ns}/events")
                    }
                    Some(_) => return Err(denied()),
                    None => "/api/v1/events".into(),
                }
            }
            Self::Logs(kind, ns, name, container, follow, previous) => {
                pod(kind, name)?;
                if (follow && previous) || !segment(container) {
                    return Err(denied());
                }
                query
                    .append_pair("container", container)
                    .append_pair("tailLines", "200")
                    .append_pair("follow", if follow { "true" } else { "false" });
                if previous {
                    query.append_pair("previous", "true");
                }
                format!("{}/log", Self::Object(kind, Some(ns), name).path()?)
            }
            Self::Groups => return Ok("/apis".into()),
            Self::Resources(group, version) => return prefix(group, version),
            Self::ApiService(group, version) => {
                let name = format!("{version}.{group}");
                if !segment(group) || !segment(version) || !segment(&name) {
                    return Err(denied());
                }
                return Ok(format!(
                    "/apis/apiregistration.k8s.io/v1/apiservices/{name}"
                ));
            }
            Self::List(kind, ns, cursor) | Self::StreamList(kind, ns, cursor) => {
                query.append_pair("limit", "500");
                if !cursor.is_empty() {
                    query.append_pair("continue", cursor);
                }
                if matches!(self, Self::StreamList(..)) {
                    stream_collection(kind, ns)?
                } else {
                    collection(kind, ns)?
                }
            }
            Self::Watch(kind, ns, version) => {
                if !kind.watchable || version.is_empty() {
                    return Err(denied());
                }
                query
                    .append_pair("watch", "true")
                    .append_pair("allowWatchBookmarks", "true")
                    .append_pair("timeoutSeconds", "240")
                    .append_pair("resourceVersion", version);
                stream_collection(kind, ns)?
            }
        };
        Ok(format!("{base}?{}", query.finish()))
    }
}
