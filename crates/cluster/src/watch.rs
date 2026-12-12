use crate::{
    client::{failure, invalid},
    policy::Read,
    Cluster,
};
use futures_util::TryStreamExt;
use http_body_util::BodyExt;
use kubecmdr_core::{Feed, Frame, KResult, Kind, Payload, SubscriptionId, View};
use kubecmdr_model::Change;
use serde_json::Value;
use tokio::{
    sync::mpsc::Sender,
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

fn field(value: &Value, key: &str) -> KResult<String> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(invalid)
}

impl Cluster {
    pub async fn watch(&self, view: View, cancel: CancellationToken) -> KResult<Feed> {
        let kind = self.resolve(&view)?;
        let target = self.target.child_token();
        let (tx, feed) = Feed::channel(cancel.clone());
        let cluster = self.clone();
        tokio::spawn(async move {
            let mut out = Output {
                tx,
                subscription: SubscriptionId::new(),
                sequence: 0,
                generation: view.generation,
            };
            tokio::select! {
                biased;
                _ = cancel.cancelled() => {},
                _ = target.cancelled() => cancel.cancel(),
                _ = async {
                    if let Err(error) = cluster.run(&kind, view.namespace.as_deref(), &mut out).await {
                        let _ = out.tx.send(Err(error)).await;
                    }
                } => {}
            }
        });
        Ok(feed)
    }

    async fn snapshot(&self, kind: &Kind, ns: Option<&str>, out: &mut Output) -> KResult<String> {
        let mut objects = Vec::new();
        let mut cursor = String::new();
        let mut version = String::new();
        loop {
            let mut page = self.json(Read::List(kind, ns, &cursor)).await?;
            let rv = field(&page["metadata"], "resourceVersion")?;
            if !version.is_empty() && version != rv {
                return Err(invalid());
            }
            version = rv;
            objects.append(page["items"].as_array_mut().ok_or_else(invalid)?);
            let next = page["metadata"]["continue"].as_str().unwrap_or_default();
            if next.is_empty() {
                break;
            }
            if next == cursor {
                return Err(invalid());
            }
            cursor = next.into();
        }
        out.emit(Payload::Change {
            change: Change::Snapshot {
                generation: out.generation,
                resource_version: version.clone(),
                objects,
            },
        })
        .await?;
        Ok(version)
    }

    async fn run(&self, kind: &Kind, ns: Option<&str>, out: &mut Output) -> KResult<()> {
        let mut version = String::new();
        let mut delay = 200;
        loop {
            let watching = !version.is_empty();
            let result = if watching {
                self.changes(kind, ns, &mut version, out, &mut delay).await
            } else {
                match self.snapshot(kind, ns, out).await {
                    Ok(rv) => {
                        version = rv;
                        continue;
                    }
                    Err(err) => Err(err),
                }
            };
            let err = match result {
                Ok(()) => failure(0),
                Err(err) => err,
            };
            if watching && err.code == "forbidden" {
                out.status("Watch unavailable. Use manual refresh.").await?;
                return out.emit(Payload::End).await;
            }
            if err.code == "expired" {
                version.clear();
            } else if !err.retryable || (!watching && out.sequence == 0) {
                return Err(err);
            }
            out.status("Data stale. Reconnecting…").await?;
            sleep(Duration::from_millis(rand::random_range(delay / 2..=delay))).await;
            delay = (delay * 2).min(10000);
        }
    }

    async fn changes(
        &self,
        kind: &Kind,
        ns: Option<&str>,
        version: &mut String,
        out: &mut Output,
        delay: &mut u64,
    ) -> KResult<()> {
        if !kind.watchable {
            return Err(failure(403));
        }
        let body = self.send(Read::Watch(kind, ns, version)).await?;
        out.status("Watching").await?;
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
            let generation = out.generation;
            let change = match event["type"].as_str() {
                Some("BOOKMARK") => None,
                Some("ADDED" | "MODIFIED") => Some(Change::Upsert {
                    generation,
                    resource_version: resource_version.clone(),
                    object,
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
                out.emit(Payload::Change { change }).await?;
            }
            *version = resource_version;
            *delay = 200;
        }
        Ok(())
    }
}
