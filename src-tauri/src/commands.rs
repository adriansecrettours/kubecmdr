use super::*;
use tauri::{ipc::Channel, State};
use tokio::sync::Notify;

#[tauri::command]
pub async fn call(app: State<'_, Desktop>, command: Command) -> KResult<Reply> {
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
) -> SubscriptionId {
    app.subscribe(subscription, channel)
}

#[tauri::command]
pub fn advance(app: State<'_, Desktop>, id: SubscriptionId) -> KResult<()> {
    app.advance(id)
}

#[tauri::command]
pub fn cancel(app: State<'_, Desktop>, id: SubscriptionId) {
    app.cancel(id)
}

impl Desktop {
    pub(super) fn subscribe(
        &self,
        subscription: Subscription,
        channel: Channel<Packet>,
    ) -> SubscriptionId {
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
                if channel.send(packet).is_err() || finished {
                    return;
                }
                ready.notified().await;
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
