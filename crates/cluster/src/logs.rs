use crate::{
    client::{failure, invalid},
    policy::{denied, Read},
    Cluster,
};
use futures_util::TryStreamExt;
use http_body_util::BodyExt;
use kubecmdr_core::{Feed, Frame, KResult, ObjectRef, Payload, SubscriptionId};
use tokio::io::AsyncReadExt;
use tokio_util::{io::StreamReader, sync::CancellationToken};

impl Cluster {
    pub async fn logs(
        &self,
        object: &ObjectRef,
        container: &str,
        follow: bool,
        previous: bool,
        cancel: CancellationToken,
    ) -> KResult<Feed> {
        let kind = self.selected(object)?;
        let ns = object.namespace.as_deref().ok_or_else(denied)?;
        let request = Read::Logs(&kind, ns, &object.name, container, follow, previous);
        request.path()?;
        let pod = self.get(&kind, object).await?;
        if pod["kind"] != "Pod"
            || !["containers", "initContainers", "ephemeralContainers"]
                .iter()
                .any(|key| {
                    pod["spec"][key]
                        .as_array()
                        .is_some_and(|items| items.iter().any(|item| item["name"] == container))
                })
        {
            return Err(denied());
        }
        let body = self.send(request).await?;
        // Pod logs have no UID precondition. Reject a replacement during stream setup.
        self.get(&kind, object).await?;
        let generation = object.view.generation;
        let (tx, feed) = Feed::channel(cancel.clone());
        let target = self.target.child_token();
        tokio::spawn(async move {
            let run = async {
                let mut reader =
                    StreamReader::new(body.into_data_stream().map_err(std::io::Error::other));
                let mut buf = [0; 8192];
                let mut pending = 0;
                let subscription = SubscriptionId::new();
                let mut sequence = 0;
                loop {
                    let count = reader
                        .read(&mut buf[pending..])
                        .await
                        .map_err(|_| failure(0))?;
                    let end = pending + count;
                    let payload = if count == 0 {
                        if pending != 0 {
                            return Err(invalid());
                        }
                        Payload::End
                    } else {
                        let (chunk, used) = decode(&buf[..end])?;
                        buf.copy_within(used..end, 0);
                        pending = end - used;
                        if chunk.is_empty() {
                            continue;
                        }
                        Payload::Log { chunk }
                    };
                    sequence += 1;
                    tx.send(Ok(Frame {
                        generation,
                        subscription,
                        sequence,
                        payload,
                    }))
                    .await
                    .map_err(|_| failure(0))?;
                    if count == 0 {
                        break;
                    }
                }
                Ok(())
            };
            tokio::select! {
                biased;
                _ = cancel.cancelled() => {},
                _ = target.cancelled() => cancel.cancel(),
                _ = async {
                    if let Err(error) = run.await {
                        let _ = tx.send(Err(error)).await;
                    }
                } => {}
            }
        });
        Ok(feed)
    }
}

fn decode(bytes: &[u8]) -> KResult<(String, usize)> {
    match std::str::from_utf8(bytes) {
        Ok(s) => Ok((s.into(), bytes.len())),
        Err(e) if e.error_len().is_none() => Ok((
            String::from_utf8_lossy(&bytes[..e.valid_up_to()]).into_owned(),
            e.valid_up_to(),
        )),
        Err(_) => Err(invalid()),
    }
}

#[test]
fn utf8_boundary_preserves_partial_character() {
    let text = "line 🌱";
    for i in 5..text.len() {
        let (first, used) = decode(&text.as_bytes()[..i]).unwrap();
        let (rest, _) = decode(&text.as_bytes()[used..]).unwrap();
        assert_eq!(first + &rest, text);
    }
}
