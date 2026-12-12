use crate::{
    client::{failure, invalid},
    policy::{denied, stream_collection, Read},
    secrets::{is_secret, secret_summary},
    Cluster,
};
use futures_util::{future::try_join_all, TryStreamExt};
use http_body_util::BodyExt;
use kubecmdr_core::{AppError, Feed, Frame, KResult, Kind, Payload, SubscriptionId, View};
use kubecmdr_model::Change;
use serde_json::Value;
use std::{collections::HashSet, io};
use tokio::{
    sync::{mpsc::Sender, Mutex},
    time::{sleep, Duration},
};
use tokio_util::{
    codec::{FramedRead, LinesCodec},
    io::StreamReader,
    sync::CancellationToken,
};

struct Output {
    tx: Sender<KResult<Frame>>,
    subscription: SubscriptionId,
    generation: u64,
    sequence: u64,
    connected: usize,
}
impl Output {
    async fn emit(&mut self, payload: Payload) -> KResult<()> {
        self.sequence += 1;
        self.tx
            .send(Ok(Frame {
                generation: self.generation,
                subscription: self.subscription,
                sequence: self.sequence,
                payload,
            }))
            .await
            .map_err(|_| failure(0))
    }
    async fn status(&mut self, message: &str) -> KResult<()> {
        self.emit(Payload::Status {
            message: message.into(),
        })
        .await
    }
}

async fn backoff(delay: &mut u64) {
    sleep(Duration::from_millis(rand::random_range(
        *delay / 2..=*delay,
    )))
    .await;
    *delay = (*delay * 2).min(10000);
}

fn field(value: &Value, key: &str) -> KResult<String> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(invalid)
}

// Leave room for the frame envelope under the browser's 64 MiB limit.
// Count normalized UTF-8 JSON bytes without allocating a second snapshot.
const SNAPSHOT_BUDGET: usize = 60 * 1024 * 1024;
fn too_large() -> AppError {
    AppError::new(
        "snapshotTooLarge",
        "list",
        "Resource list too large. Select a narrower namespace or a different resource.",
        false,
    )
}
fn charge(remaining: &mut usize, value: &Value) -> KResult<()> {
    struct Budget<'a>(&'a mut usize);
    impl io::Write for Budget<'_> {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            *self.0 = self
                .0
                .checked_sub(data.len())
                .ok_or(io::ErrorKind::FileTooLarge)?;
            Ok(data.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    serde_json::to_writer(Budget(remaining), value).map_err(|_| too_large())
}

fn stream_object(object: Value, kind: &Kind) -> KResult<Value> {
    if is_secret(kind) {
        secret_summary(&object)
    } else {
        with_type(object, kind)
    }
}

pub(crate) fn with_type(mut object: Value, kind: &Kind) -> KResult<Value> {
    if !object.is_object() {
        return Err(invalid());
    }
    if object["kind"].as_str().is_none_or(str::is_empty) {
        object["kind"] = kind.kind.clone().into();
    }
    if object["apiVersion"].as_str().is_none_or(str::is_empty) {
        object["apiVersion"] = if kind.group.is_empty() {
            kind.version.clone().into()
        } else {
            format!("{}/{}", kind.group, kind.version).into()
        };
    }
    Ok(object)
}

// More than this many open watches on one selected kind are replaced by
// one cluster-wide watch filtered here, before any objects reach the host.
const SCOPED_LIMIT: usize = 8;

#[derive(Clone, Copy)]
struct Scope<'a> {
    namespace: Option<&'a str>,
    selected: &'a HashSet<String>,
}
impl Scope<'_> {
    fn includes(&self, object: &Value) -> bool {
        self.selected.is_empty()
            || object["metadata"]["namespace"].as_str().is_some_and(|ns| {
                self.namespace
                    .map_or_else(|| self.selected.contains(ns), |expected| expected == ns)
            })
    }

    fn describe(&self, mut error: AppError) -> AppError {
        if error.code == "forbidden" && !self.selected.is_empty() {
            error.message = match self.namespace {
                Some(ns) => format!("Access denied in namespace {ns}."),
                None => format!("Access to all namespaces denied. Select up to {SCOPED_LIMIT} namespaces for scoped reads."),
            };
        }
        error
    }
}

impl Cluster {
    pub async fn watch(&self, view: View, cancel: CancellationToken) -> KResult<Feed> {
        self.start(view, vec![], cancel)
    }

    pub async fn watch_namespaces(
        &self,
        view: View,
        namespaces: Vec<String>,
        cancel: CancellationToken,
    ) -> KResult<Feed> {
        if view.namespace.is_some() || namespaces.len() < 2 {
            return Err(denied());
        }
        self.start(view, namespaces, cancel)
    }

    fn start(
        &self,
        view: View,
        namespaces: Vec<String>,
        cancel: CancellationToken,
    ) -> KResult<Feed> {
        let kind = self.resolve_stream(&view)?;
        let mut selected = HashSet::new();
        if is_secret(&kind) {
            selected.extend(view.namespace.iter().cloned());
        }
        for ns in &namespaces {
            stream_collection(&kind, Some(ns))?;
            if !selected.insert(ns.clone()) {
                return Err(denied());
            }
        }
        let target = self.target.child_token();
        let (tx, feed) = Feed::channel(cancel.clone());
        let cluster = self.clone();
        tokio::spawn(async move {
            let scopes = if (2..=SCOPED_LIMIT).contains(&namespaces.len()) {
                namespaces
                    .iter()
                    .map(|ns| Scope {
                        namespace: Some(ns.as_str()),
                        selected: &selected,
                    })
                    .collect()
            } else {
                vec![Scope {
                    namespace: view.namespace.as_deref(),
                    selected: &selected,
                }]
            };
            let mut out = Mutex::new(Output {
                tx,
                subscription: SubscriptionId::new(),
                sequence: 0,
                connected: 0,
                generation: view.generation,
            });
            tokio::select! {
                biased;
                _ = cancel.cancelled() => {},
                _ = target.cancelled() => cancel.cancel(),
                _ = async {
                    if let Err(error) = cluster.run(&kind, &scopes, &mut out).await {
                        let _ = out.get_mut().tx.send(Err(error)).await;
                    }
                } => {}
            }
        });
        Ok(feed)
    }

    async fn list(
        &self,
        kind: &Kind,
        scope: Scope<'_>,
        objects: &mut Vec<Value>,
        remaining: &mut usize,
    ) -> KResult<String> {
        let mut cursor = String::new();
        let mut seen = HashSet::new();
        let mut version = String::new();
        loop {
            let mut page = self
                .json(Read::StreamList(kind, scope.namespace, &cursor))
                .await?;
            let rv = field(&page["metadata"], "resourceVersion")?;
            if !version.is_empty() && version != rv {
                return Err(invalid());
            }
            version = rv;
            // Bound both the original Secret pages and the normalized snapshot.
            let mut raw_remaining = *remaining;
            if is_secret(kind) {
                charge(&mut raw_remaining, &page)?;
            }
            for object in page["items"].as_array_mut().ok_or_else(invalid)? {
                *object = stream_object(object.take(), kind)?;
            }
            // Include metadata so even empty pages and cursor storage are bounded.
            charge(remaining, &page)?;
            *remaining = (*remaining).min(raw_remaining);
            let items = page["items"].as_array_mut().ok_or_else(invalid)?;
            items.retain(|o| scope.includes(o));
            objects.append(items);
            let next = page["metadata"]["continue"].as_str().unwrap_or_default();
            if next.is_empty() {
                break;
            }
            if !seen.insert(next.to_owned()) {
                return Err(invalid());
            }
            if seen.len() >= 4096 {
                return Err(too_large());
            }
            cursor = next.into();
        }
        Ok(version)
    }

    async fn snapshot(
        &self,
        kind: &Kind,
        scopes: &[Scope<'_>],
        out: &mut Output,
    ) -> KResult<Vec<String>> {
        let mut objects = Vec::new();
        let mut remaining = SNAPSHOT_BUDGET;
        let mut versions = Vec::new();
        for scope in scopes {
            let rv = self
                .list(kind, *scope, &mut objects, &mut remaining)
                .await
                .map_err(|e| scope.describe(e))?;
            versions.push(rv);
        }
        out.emit(Payload::Change {
            change: Change::Snapshot {
                generation: out.generation,
                // A merged snapshot has no single Kubernetes resourceVersion.
                resource_version: if versions.len() == 1 {
                    versions[0].clone()
                } else {
                    String::new()
                },
                objects,
            },
        })
        .await?;
        Ok(versions)
    }

    async fn run(
        &self,
        kind: &Kind,
        scopes: &[Scope<'_>],
        output: &mut Mutex<Output>,
    ) -> KResult<()> {
        let mut delay = 200;
        loop {
            let out = output.get_mut();
            let versions = match self.snapshot(kind, scopes, out).await {
                Ok(versions) => versions,
                Err(err) if err.code != "expired" && (!err.retryable || out.sequence == 0) => {
                    return Err(err)
                }
                Err(_) => {
                    backoff(&mut delay).await;
                    continue;
                }
            };
            // Scoped streams advance independently. A 410 drops the
            // whole group and replaces the merged snapshot atomically.
            out.connected = 0;
            let watches = scopes
                .iter()
                .zip(versions)
                .map(|(scope, version)| self.follow(kind, *scope, version, output, scopes.len()));
            let Err(err) = try_join_all(watches).await else {
                return Ok(());
            };
            let out = output.get_mut();
            if err.code == "forbidden" {
                let reason = if kind.watchable {
                    format!(" {}", err.message)
                } else {
                    String::new()
                };
                out.status(&format!("Watch unavailable.{reason} Use manual refresh."))
                    .await?;
                return out.emit(Payload::End).await;
            }
            if err.code != "expired" {
                return Err(err);
            }
            out.status("Data stale. Reconnecting…").await?;
            backoff(&mut delay).await;
        }
    }

    async fn follow(
        &self,
        kind: &Kind,
        scope: Scope<'_>,
        mut version: String,
        output: &Mutex<Output>,
        total: usize,
    ) -> KResult<()> {
        let mut delay = 200;
        loop {
            if !kind.watchable {
                return Err(failure(403));
            }
            let result = match self
                .send(Read::Watch(kind, scope.namespace, &version))
                .await
            {
                Ok(body) => {
                    {
                        let mut out = output.lock().await;
                        out.connected += 1;
                        if out.connected == total {
                            out.status("Watching").await?;
                        }
                    }
                    let result = self
                        .changes(kind, scope, body, &mut version, output, &mut delay)
                        .await;
                    output.lock().await.connected -= 1;
                    result
                }
                Err(err) => Err(err),
            };
            let err = result.err().unwrap_or_else(|| failure(0));
            if !err.retryable || err.code == "expired" {
                return Err(scope.describe(err));
            }
            output
                .lock()
                .await
                .status("Data stale. Reconnecting…")
                .await?;
            backoff(&mut delay).await;
        }
    }

    async fn changes(
        &self,
        kind: &Kind,
        scope: Scope<'_>,
        body: kube_client::client::Body,
        version: &mut String,
        output: &Mutex<Output>,
        delay: &mut u64,
    ) -> KResult<()> {
        let generation = output.lock().await.generation;
        let reader = StreamReader::new(
            body.into_data_stream()
                .map_err(|_| std::io::Error::other("watch interrupted")),
        );
        let mut lines = FramedRead::new(reader, LinesCodec::new_with_max_length(16 * 1024 * 1024));
        while let Some(line) = lines.try_next().await.map_err(|_| failure(0))? {
            if line.trim().is_empty() {
                continue;
            }
            let mut event: Value = serde_json::from_str(&line).map_err(|_| failure(0))?;
            let object = event.get_mut("object").ok_or_else(invalid)?.take();
            if event["type"] == "ERROR" {
                return Err(failure(
                    object["code"]
                        .as_u64()
                        .and_then(|n| n.try_into().ok())
                        .unwrap_or(0),
                ));
            }
            let meta = &object["metadata"];
            let resource_version = field(meta, "resourceVersion")?;
            if !scope.includes(&object) {
                *version = resource_version;
                continue;
            }
            let change = match event["type"].as_str() {
                Some("BOOKMARK") => None,
                Some("ADDED" | "MODIFIED") => Some(Change::Upsert {
                    generation,
                    resource_version: resource_version.clone(),
                    object: stream_object(object, kind)?,
                }),
                Some("DELETED") => Some(Change::Delete {
                    generation,
                    resource_version: resource_version.clone(),
                    name: field(meta, "name")?,
                    namespace: meta["namespace"].as_str().map(str::to_owned),
                    uid: field(meta, "uid")?,
                }),
                _ => return Err(invalid()),
            };
            if let Some(change) = change {
                output.lock().await.emit(Payload::Change { change }).await?;
            }
            *version = resource_version;
            *delay = 200;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn valid_pages_can_exceed_combined_snapshot_budget() {
        let first = serde_json::json!({"metadata":{"resourceVersion":"v","continue":"a"},"items":[{"kind":"Pod","apiVersion":"v1","metadata":{"name":"first","uid":"1"}}]});
        let second = serde_json::json!({"metadata":{"resourceVersion":"v"},"items":[{"kind":"Pod","apiVersion":"v1","metadata":{"name":"second","uid":"2"}}]});
        let limit = serde_json::to_vec(&first).unwrap().len() + 1;
        charge(&mut { limit }, &second).unwrap();
        let mut remaining = limit;
        charge(&mut remaining, &first).unwrap();
        let error = charge(&mut remaining, &second).unwrap_err();
        assert_eq!(error.code, "snapshotTooLarge");
        assert!(!error.retryable);
        assert!(error.message.contains("namespace"));
    }
}
