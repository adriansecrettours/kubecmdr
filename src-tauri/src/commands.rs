use super::*;
use tauri::{ipc::Channel, State};
use tokio::sync::Notify;

#[tauri::command]
pub async fn call(app: State<'_, Desktop>, command: Command) -> KResult<Reply> {
    if matches!(
        command,
        Command::ClaimVolume { .. } | Command::EndVolume { .. } | Command::ExtendVolume { .. }
    ) {
        return Err(volume::denied());
    }
    app.call(command).await
}

#[tauri::command]
pub async fn evaluate(input: ModelInput) -> ModelOutput {
    project(input)
}

pub struct Stream {
    demand: Arc<Notify>,
    task: tauri::async_runtime::JoinHandle<()>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum Packet {
    Frame { frame: Frame },
    Error { error: AppError },
    End,
}

#[tauri::command]
pub fn subscribe(
    app: State<'_, Desktop>,
    subscription: Subscription,
    channel: Channel<Packet>,
) -> KResult<SubscriptionId> {
    if matches!(
        subscription,
        Subscription::VolumeRead { .. } | Subscription::VolumeStatus { .. }
    ) {
        return Err(volume::denied());
    }
    Ok(app.subscribe(subscription, channel))
}

#[tauri::command]
pub fn advance(app: State<'_, Desktop>, id: SubscriptionId) -> KResult<()> {
    app.advance(id)
}

#[tauri::command]
pub fn cancel(app: State<'_, Desktop>, id: SubscriptionId) {
    app.cancel(id)
}

async fn acknowledged(ready: &Notify, timeout: std::time::Duration) -> bool {
    tokio::time::timeout(timeout, ready.notified())
        .await
        .is_ok()
}

impl Desktop {
    pub(super) fn subscribe(
        &self,
        subscription: Subscription,
        channel: Channel<Packet>,
    ) -> SubscriptionId {
        self.forward(subscription, channel, None)
    }

    pub(super) fn forward(
        &self,
        subscription: Subscription,
        channel: Channel<Packet>,
        parent: Option<Channel<volume::Event>>,
    ) -> SubscriptionId {
        let status = match (&subscription, parent) {
            (Subscription::VolumeStatus { handle }, Some(parent)) => Some((handle.clone(), parent)),
            _ => None,
        };
        let id = SubscriptionId::new();
        let engine = self.engine.clone();
        let owner = self.owner;
        let demand = Arc::new(Notify::new());
        let ready = demand.clone();
        let task = tauri::async_runtime::spawn(async move {
            ready.notified().await;
            let mut feed = match engine.subscribe(owner, subscription).await {
                Ok(feed) => feed,
                Err(error) => {
                    let _ = channel.send(Packet::Error { error });
                    return;
                }
            };
            loop {
                let packet = match feed.recv().await {
                    Some(Ok(frame)) => Packet::Frame { frame },
                    Some(Err(error)) => Packet::Error { error },
                    None => Packet::End,
                };
                let finished = !matches!(packet, Packet::Frame { .. });
                if finished {
                    // Start the owner's cleanup lookup before the child can
                    // cancel this IPC task on receipt of the terminal packet.
                    if let Some((handle, parent)) = status {
                        tauri::async_runtime::spawn(volume::finish(
                            engine,
                            owner,
                            Some(handle),
                            parent,
                        ));
                    }
                    let _ = channel.send(packet);
                    return;
                }
                if channel.send(packet).is_err() {
                    break;
                }
                // A suspended or crashed renderer may never destroy its window.
                if status.is_some() {
                    if !acknowledged(&ready, std::time::Duration::from_secs(20)).await {
                        break;
                    }
                } else {
                    ready.notified().await;
                }
            }
            drop(feed);
            if let Some((handle, parent)) = status {
                volume::finish(engine, owner, Some(handle), parent).await;
            }
        });
        self.streams
            .lock()
            .unwrap()
            .insert(id, Stream { demand, task });
        id
    }

    pub(super) fn advance(&self, id: SubscriptionId) -> KResult<()> {
        let streams = self.streams.lock().unwrap();
        let stream = streams
            .get(&id)
            .ok_or_else(|| AppError::new("closed", "subscribe", "Stream closed.", false))?;
        stream.demand.notify_one();
        Ok(())
    }

    pub(super) fn cancel(&self, id: SubscriptionId) {
        self.streams.lock().unwrap().remove(&id);
    }
}

#[tokio::test]
async fn volume_window_lost_status_receiver_times_out() {
    let ready = Notify::new();
    let timeout = std::time::Duration::from_millis(10);
    ready.notify_one();
    assert!(acknowledged(&ready, timeout).await);
    assert!(!acknowledged(&ready, timeout).await);
}
