use super::*;
use std::collections::HashSet;
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::sync::oneshot;

pub(super) fn denied() -> AppError {
    AppError::new(
        "volumeWindow",
        "browseVolume",
        "Volume window unavailable.",
        false,
    )
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Info {
    cluster: String,
    namespace: String,
    claim: String,
    can_extend: bool,
    #[serde(default)]
    temporary_claim: bool,
}
#[derive(serde::Serialize)]
pub struct Handoff {
    ticket: Redacted<String>,
    info: Option<Info>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Event {
    Closed,
    Finished { cleanup: Option<Cleanup> },
}

pub(super) struct Child {
    send: Option<oneshot::Sender<Handoff>>,
    receive: Option<oneshot::Receiver<Handoff>>,
    ticket: Option<Redacted<String>>,
    handle: Option<Redacted<String>>,
    streams: HashSet<SubscriptionId>,
    parent: Channel<Event>,
}

#[derive(Default)]
pub(super) struct Windows(HashMap<String, Child>);
impl Windows {
    pub(super) fn reserve(&mut self, parent: Channel<Event>) -> String {
        let label = format!("volume-{}", volume_capability());
        let (send, receive) = oneshot::channel();
        self.0.insert(
            label.clone(),
            Child {
                send: Some(send),
                receive: Some(receive),
                ticket: None,
                handle: None,
                streams: HashSet::new(),
                parent,
            },
        );
        label
    }
    fn child(&mut self, label: &str) -> KResult<&mut Child> {
        self.0.get_mut(label).ok_or_else(denied)
    }
    pub(super) fn receive(&mut self, label: &str) -> KResult<oneshot::Receiver<Handoff>> {
        self.child(label)?.receive.take().ok_or_else(denied)
    }
    pub(super) fn remove(&mut self, label: &str) -> Option<Child> {
        self.0.remove(label)
    }
}

impl Desktop {
    pub(super) fn close_volume(&self, label: &str) {
        let child = self.volumes.lock().unwrap().remove(label);
        if let Some(child) = child {
            for id in child.streams {
                self.cancel(id);
            }
            let _ = child.parent.send(Event::Closed);
            tauri::async_runtime::spawn(finish(
                self.engine.clone(),
                self.owner,
                child.handle,
                child.parent,
            ));
        }
    }
}

pub(super) async fn finish(
    engine: Arc<Engine>,
    owner: SessionId,
    handle: Option<Redacted<String>>,
    parent: Channel<Event>,
) {
    let cleanup = if let Some(handle) = handle {
        match engine.call(owner, Command::EndVolume { handle }).await {
            Ok(Reply::VolumeEnded { cleanup }) => Some(cleanup),
            _ => None,
        }
    } else {
        None
    };
    let _ = parent.send(Event::Finished { cleanup });
}

#[tauri::command]
pub async fn open_volume(
    window: WebviewWindow,
    app: State<'_, Desktop>,
    parent: Channel<Event>,
) -> KResult<String> {
    let label = app.volumes.lock().unwrap().reserve(parent);
    if tauri::WebviewWindowBuilder::new(window.app_handle(), &label, tauri::WebviewUrl::default())
        .title("Browse volume · Read-only")
        .inner_size(1024., 720.)
        .build()
        .is_err()
    {
        app.close_volume(&label);
        return Err(denied());
    }
    Ok(label)
}

#[tauri::command]
pub async fn control_volume(
    window: WebviewWindow,
    app: State<'_, Desktop>,
    label: String,
    action: String,
) -> KResult<()> {
    app.volumes.lock().unwrap().child(&label)?;
    let target = window.get_webview_window(&label).ok_or_else(denied)?;
    match action.as_str() {
        "close" => target.destroy(),
        "focus" => target.unminimize().and_then(|_| target.set_focus()),
        _ => return Err(denied()),
    }
    .map_err(|_| denied())
}

#[tauri::command]
pub fn deliver_volume(
    app: State<'_, Desktop>,
    label: String,
    ticket: Redacted<String>,
    info: Option<Info>,
) -> KResult<()> {
    let mut windows = app.volumes.lock().unwrap();
    let child = windows.child(&label)?;
    let send = child.send.take().ok_or_else(denied)?;
    child.ticket = Some(ticket.clone());
    send.send(Handoff { ticket, info }).map_err(|_| denied())
}

#[tauri::command]
pub async fn receive_volume(window: WebviewWindow, app: State<'_, Desktop>) -> KResult<Handoff> {
    let receive = app.volumes.lock().unwrap().receive(window.label())?;
    receive.await.map_err(|_| denied())
}

impl Child {
    fn check(&self, handle: &Redacted<String>) -> KResult<()> {
        if self.handle.as_ref().map(Redacted::as_str) != Some(handle.as_str()) {
            return Err(denied());
        }
        Ok(())
    }
    fn authorize(&mut self, command: &Command) -> KResult<()> {
        match command {
            Command::ClaimVolume { ticket }
                if self.ticket.as_ref().map(Redacted::as_str) == Some(ticket.as_str()) =>
            {
                self.ticket = None;
                Ok(())
            }
            Command::ExtendVolume { handle } | Command::EndVolume { handle } => self.check(handle),
            _ => Err(denied()),
        }
    }
}

#[tauri::command]
pub async fn volume_call(
    window: WebviewWindow,
    app: State<'_, Desktop>,
    command: Command,
) -> KResult<Reply> {
    app.child_call(window.label(), command).await
}

impl Desktop {
    async fn child_call(&self, label: &str, command: Command) -> KResult<Reply> {
        self.volumes
            .lock()
            .unwrap()
            .child(label)?
            .authorize(&command)?;
        let claiming = matches!(command, Command::ClaimVolume { .. });
        let reply = self.call(command).await;
        let mut windows = self.volumes.lock().unwrap();
        let child = windows.child(label)?;
        if claiming && reply.is_err() {
            let _ = child.parent.send(Event::Finished { cleanup: None });
        }
        let reply = reply?;
        match &reply {
            Reply::VolumeClaimed { handle } => child.handle = Some(handle.clone()),
            Reply::VolumeEnded { cleanup } => {
                let _ = child.parent.send(Event::Finished {
                    cleanup: Some(cleanup.clone()),
                });
            }
            _ => {}
        }
        Ok(reply)
    }
}

#[tauri::command]
pub fn volume_subscribe(
    window: WebviewWindow,
    app: State<'_, Desktop>,
    subscription: Subscription,
    channel: Channel<commands::Packet>,
) -> KResult<SubscriptionId> {
    let mut windows = app.volumes.lock().unwrap();
    let child = windows.child(window.label())?;
    match &subscription {
        Subscription::VolumeRead { handle, .. } | Subscription::VolumeStatus { handle } => {
            child.check(handle)?
        }
        _ => return Err(denied()),
    }
    let id = app.forward(subscription, channel, Some(child.parent.clone()));
    child.streams.insert(id);
    Ok(id)
}

#[tauri::command]
pub fn volume_advance(
    window: WebviewWindow,
    app: State<'_, Desktop>,
    id: SubscriptionId,
) -> KResult<()> {
    if !app
        .volumes
        .lock()
        .unwrap()
        .child(window.label())?
        .streams
        .contains(&id)
    {
        return Err(denied());
    }
    app.advance(id)
}
#[tauri::command]
pub fn volume_cancel(
    window: WebviewWindow,
    app: State<'_, Desktop>,
    id: SubscriptionId,
) -> KResult<()> {
    if !app
        .volumes
        .lock()
        .unwrap()
        .child(window.label())?
        .streams
        .remove(&id)
    {
        return Err(denied());
    }
    app.cancel(id);
    Ok(())
}

#[test]
fn volume_window_limits_child_commands_and_handles() {
    let mut windows = Windows::default();
    let label = windows.reserve(Channel::new(|_| Ok(())));
    let child = windows.child(&label).unwrap();
    let claim = Command::ClaimVolume {
        ticket: "one".to_owned().into(),
    };
    assert!(child.authorize(&claim).is_err());
    child.ticket = Some("one".to_owned().into());
    child.authorize(&claim).unwrap();
    assert!(child.authorize(&claim).is_err());
    assert!(child.authorize(&Command::Sources).is_err());
    child.handle = Some("private".to_owned().into());
    assert!(child
        .authorize(&Command::ExtendVolume {
            handle: "other".to_owned().into()
        })
        .is_err());
    child
        .authorize(&Command::EndVolume {
            handle: "private".to_owned().into(),
        })
        .unwrap();
}

#[tokio::test]
async fn volume_window_destruction_cancels_waiting_stream_and_handoff() {
    let home = tempfile::tempdir().unwrap();
    let desktop = Desktop::new(home.path()).unwrap();
    let (events, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
    let channel = Channel::new(move |body| {
        events.send(body.deserialize().unwrap()).unwrap();
        Ok(())
    });
    let label = desktop.volumes.lock().unwrap().reserve(channel);
    let waiting = desktop.volumes.lock().unwrap().receive(&label).unwrap();
    let stream = desktop.subscribe(
        Subscription::VolumeStatus {
            handle: "private".to_owned().into(),
        },
        Channel::new(|_| Ok(())),
    );
    desktop
        .volumes
        .lock()
        .unwrap()
        .child(&label)
        .unwrap()
        .streams
        .insert(stream);
    desktop.close_volume(&label);
    assert!(waiting.await.is_err());
    assert!(desktop.advance(stream).is_err());
    assert_eq!(rx.recv().await.unwrap()["type"], "closed");
    assert_eq!(rx.recv().await.unwrap()["type"], "finished");
}

#[tokio::test]
async fn volume_window_expired_claim_releases_parent_without_destroying_error_window() {
    let home = tempfile::tempdir().unwrap();
    let desktop = Desktop::new(home.path()).unwrap();
    let (events, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
    let channel = Channel::new(move |body| {
        events.send(body.deserialize().unwrap()).unwrap();
        Ok(())
    });
    let label = desktop.volumes.lock().unwrap().reserve(channel.clone());
    let ticket: Redacted<String> = String::from("stale").into();
    desktop
        .volumes
        .lock()
        .unwrap()
        .child(&label)
        .unwrap()
        .ticket = Some(ticket.clone());
    let error = desktop
        .child_call(&label, Command::ClaimVolume { ticket })
        .await
        .unwrap_err();
    assert_eq!(error.code, "volumeExpired");
    assert_eq!(
        rx.try_recv().unwrap(),
        serde_json::json!({"type":"finished","cleanup":null})
    );
    let mut windows = desktop.volumes.lock().unwrap();
    assert!(windows.child(&label).is_ok());
    let next = windows.reserve(channel);
    assert!(windows.receive(&next).is_ok());
}

#[cfg(test)]
#[path = "../../crates/engine/tests/support/volume_cluster.rs"]
mod volume_cluster;

#[tokio::test]
async fn volume_window_disconnect_reports_unconfirmed_job_without_child_ack() {
    use serde_json::Value;
    let cluster = volume_cluster::start(false, true).await;
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".kube");
    std::fs::create_dir(&dir).unwrap();
    let ca = dir.join("ca.pem");
    std::fs::write(&ca, &cluster.ca).unwrap();
    std::fs::write(dir.join("config"),format!(
        "contexts: [{{name: synthetic, context: {{cluster: c, user: u, namespace: ns}}}}]\nusers: [{{name: u, user: {{token: synthetic}}}}]\nclusters: [{{name: c, cluster: {{server: '{}', certificate-authority: '{}'}}}}]\n",
        cluster.endpoint,ca.display()
    )).unwrap();
    let desktop = Desktop::new(home.path()).unwrap();
    let Reply::Sources { sources, .. } = desktop.call(Command::Sources).await.unwrap() else {
        panic!()
    };
    let selection = Selection::Local {
        source: sources[0].id,
        context: "synthetic".into(),
    };
    let Reply::Connected { connection, .. } =
        desktop.call(Command::Connect { selection }).await.unwrap()
    else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = desktop.call(Command::Kinds { connection }).await.unwrap()
    else {
        panic!()
    };
    let object = ObjectRef {
        view: View {
            connection,
            resource: kinds.iter().find(|k| k.namespaced).unwrap().id,
            namespace: Some("ns".into()),
            generation: 9,
        },
        namespace: Some("ns".into()),
        name: "data".into(),
        uid: "a".into(),
    };
    let Reply::VolumeOffer { offer } = desktop
        .call(Command::InspectVolume { object })
        .await
        .unwrap()
    else {
        panic!()
    };
    let Reply::VolumeStarted { ticket } = desktop
        .call(Command::StartVolume {
            offer: offer.offer,
            trusted: true,
            confirm_rebind: false,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    let (events, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let parent = Channel::new(move |body| {
        events.send(body.deserialize().unwrap()).unwrap();
        Ok(())
    });
    let label = desktop.volumes.lock().unwrap().reserve(parent.clone());
    desktop
        .volumes
        .lock()
        .unwrap()
        .child(&label)
        .unwrap()
        .ticket = Some(ticket.clone());
    let Reply::VolumeClaimed { handle } = desktop
        .child_call(&label, Command::ClaimVolume { ticket })
        .await
        .unwrap()
    else {
        panic!()
    };
    let (packets, mut frames) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let stream = desktop.forward(
        Subscription::VolumeStatus { handle },
        Channel::new(move |body| {
            packets.send(body.deserialize().unwrap()).unwrap();
            Ok(())
        }),
        Some(parent),
    );
    tokio::time::timeout(std::time::Duration::from_secs(20), async {
        loop {
            desktop.advance(stream).unwrap();
            let packet = frames.recv().await.unwrap();
            assert!(packet["frame"].is_object(), "{packet:?}");
            if packet["frame"]["payload"]["status"]["phase"] == "ready" {
                break;
            }
        }
        desktop.advance(stream).unwrap();
        desktop
            .call(Command::Disconnect { connection })
            .await
            .unwrap();
        assert_eq!(frames.recv().await.unwrap(), Value::Null);
        desktop.cancel(stream);
        let result = rx.recv().await.unwrap();
        let trace: &volume_cluster::Trace = &cluster.trace;
        let requests = trace.lock().unwrap();
        let job = requests
            .iter()
            .find(|r| r.method == "POST" && r.path.ends_with("/jobs"))
            .unwrap();
        assert_eq!(result["type"], "finished");
        assert_eq!(result["cleanup"]["type"], "pending");
        assert_eq!(result["cleanup"]["namespace"], "ns");
        assert_eq!(result["cleanup"]["name"], job.body["metadata"]["name"]);
    })
    .await
    .unwrap();
}
