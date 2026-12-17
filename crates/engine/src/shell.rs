use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::SinkExt;
use kubecmdr_cluster::{ShellIo, TerminalSize};
use std::{future::pending, io::ErrorKind, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{mpsc, watch},
    time::timeout,
};

const CHUNK: usize = 16 * 1024;
const STALL: Duration = Duration::from_secs(10);
type Handle = (ConnectionId, SubscriptionId);

pub(super) struct Control {
    cancel: CancellationToken,
    input: mpsc::Sender<Vec<u8>>,
    resize: watch::Sender<Option<(u16, u16)>>,
}

struct Registration {
    owner: Arc<Owner>,
    handle: Handle,
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.owner.state.lock().unwrap().shells.remove(&self.handle);
    }
}

fn local(mode: Mode) -> KResult<()> {
    match mode {
        Mode::Desktop | Mode::LocalWeb => Ok(()),
        Mode::Hosted => Err(AppError::new(
            "shellUnavailable",
            "shell",
            "Container shells are available only in local sessions.",
            false,
        )),
    }
}

fn unavailable() -> AppError {
    AppError::new(
        "shellUnavailable",
        "shell",
        "Container shell unavailable.",
        false,
    )
}

fn setup_error(error: AppError) -> AppError {
    let (code, message) = match error.code.as_str() {
        "unauthorized" => (
            "unauthorized",
            "Check cluster credentials or sign in again.",
        ),
        "forbidden" => ("forbidden", "Kubernetes access denied."),
        "notFound" | "containerUnavailable" => (
            "containerUnavailable",
            "The selected container is no longer available or running.",
        ),
        _ => return unavailable(),
    };
    AppError::new(code, "shell", message, false)
}

fn transport() -> AppError {
    AppError::new(
        "shellTransport",
        "shell",
        "Container shell ended unexpectedly.",
        false,
    )
}

fn invalid_input() -> AppError {
    AppError::new("invalidShellInput", "shell", "Invalid shell input.", false)
}

impl Engine {
    pub(super) fn start_shell(
        &self,
        id: SessionId,
        object: ObjectRef,
        container: String,
    ) -> KResult<Feed> {
        let owner = self.owner(id)?;
        local(owner.registry.mode())?;
        let connection = object.view.connection;
        let (cluster, scope) = self.cluster(id, &owner, connection)?;
        // Keep explicit close independent of the input queue. Feed drop and
        // connection loss cancel both the feed and its running shell.
        let cancel = scope.child_token();
        let shell = SubscriptionId::new();
        let (sender, feed) = Feed::channel(scope);
        let mut frames = Frames {
            sender,
            generation: object.view.generation,
            subscription: shell,
            sequence: 0,
        };

        let life = owner.life.clone();
        tokio::spawn(async move {
            let session = async {
                let io = cluster
                    .open_shell(&object, &container, cancel.clone())
                    .await
                    .map_err(setup_error)?;
                let (input, inputs) = mpsc::channel(32);
                let (resize, sizes) = watch::channel(None);
                let handle = (connection, shell);
                {
                    let mut state = owner.state.lock().unwrap();
                    if cancel.is_cancelled() {
                        return Ok(());
                    }
                    state.shells.insert(
                        handle,
                        Control {
                            cancel: cancel.clone(),
                            input,
                            resize,
                        },
                    );
                }
                let registration = Registration { owner, handle };
                frames.send(Payload::ShellReady).await?;
                let code = pump(io, &mut frames, inputs, sizes).await?;
                drop(registration);
                frames.send(Payload::ShellExit { code }).await?;
                frames.send(Payload::End).await
            };
            let result = tokio::select! {
                biased;
                _ = life.cancelled() => return,
                _ = cancel.cancelled() => return,
                result = session => result,
            };
            if let Err(error) = result {
                tokio::select! {
                    biased;
                    _ = life.cancelled() => {},
                    _ = cancel.cancelled() => {},
                    _ = timeout(STALL, frames.sender.send(Err(error))) => {},
                }
            }
        });
        Ok(feed)
    }

    pub(super) fn shell_control(&self, id: SessionId, cmd: Command) -> KResult<Reply> {
        let owner = self.owner(id)?;
        local(owner.registry.mode())?;
        let handle = match &cmd {
            Command::ShellInput {
                connection, shell, ..
            }
            | Command::ShellResize {
                connection, shell, ..
            }
            | Command::ShellClose { connection, shell } => (*connection, *shell),
            _ => unreachable!(),
        };
        self.sessions.get(id, handle.0)?;
        let state = owner.state.lock().unwrap();
        let control = state
            .shells
            .get(&handle)
            .filter(|control| !control.cancel.is_cancelled())
            .ok_or_else(unavailable)?;
        match cmd {
            Command::ShellInput { data, .. } => {
                if data.as_ref().len() > CHUNK.div_ceil(3) * 4 {
                    return Err(invalid_input());
                }
                let input = STANDARD.decode(data).map_err(|_| invalid_input())?;
                if input.len() > CHUNK {
                    return Err(invalid_input());
                }
                control.input.try_send(input).map_err(|err| match err {
                    mpsc::error::TrySendError::Full(_) => AppError::new(
                        "shellBusy",
                        "shell",
                        "Container shell input is busy.",
                        false,
                    ),
                    mpsc::error::TrySendError::Closed(_) => unavailable(),
                })?;
            }
            Command::ShellResize { cols, rows, .. } => {
                if cols == 0 || rows == 0 {
                    return Err(AppError::new(
                        "invalidShellSize",
                        "shell",
                        "Invalid shell dimensions.",
                        false,
                    ));
                }
                control
                    .resize
                    .send(Some((cols, rows)))
                    .map_err(|_| unavailable())?;
            }
            Command::ShellClose { .. } => control.cancel.cancel(),
            _ => unreachable!(),
        }
        Ok(Reply::ShellAck)
    }
}

struct Frames {
    sender: mpsc::Sender<KResult<Frame>>,
    generation: u64,
    subscription: SubscriptionId,
    sequence: u64,
}

impl Frames {
    async fn send(&mut self, payload: Payload) -> KResult<()> {
        self.sequence += 1;
        timeout(
            STALL,
            self.sender.send(Ok(Frame {
                generation: self.generation,
                subscription: self.subscription,
                sequence: self.sequence,
                payload,
            })),
        )
        .await
        .map_err(|_| transport())?
        .map_err(|_| transport())
    }
}

async fn pump(
    mut io: ShellIo,
    frames: &mut Frames,
    mut inputs: mpsc::Receiver<Vec<u8>>,
    mut sizes: watch::Receiver<Option<(u16, u16)>>,
) -> KResult<Option<i32>> {
    let output = async {
        let mut buffer = vec![0; CHUNK];
        loop {
            let n = io.stdout.read(&mut buffer).await.map_err(|_| transport())?;
            if n == 0 {
                break;
            }
            frames
                .send(Payload::ShellOutput {
                    data: STANDARD.encode(&buffer[..n]).into(),
                })
                .await?;
        }
        match timeout(STALL, &mut io.exit).await {
            Ok(Ok(code)) => Ok(code),
            Ok(Err(error)) if error.code == "shellUnavailable" => Err(unavailable()),
            _ => Err(transport()),
        }
    };
    // Kube closes both control channels after remote status. Drop their
    // queues and let stdout and status determine the outcome of the shell.
    let input = async {
        while let Some(bytes) = inputs.recv().await {
            match timeout(STALL, io.stdin.write_all(&bytes)).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) if error.kind() == ErrorKind::BrokenPipe => break,
                _ => return Err(transport()),
            }
        }
        drop(inputs);
        pending().await
    };
    let resize = async {
        while sizes.changed().await.is_ok() {
            let size = *sizes.borrow_and_update();
            if let Some((width, height)) = size {
                match timeout(STALL, io.resize.send(TerminalSize { width, height })).await {
                    Ok(Ok(())) => {}
                    Ok(Err(error)) if error.is_disconnected() => break,
                    _ => return Err(transport()),
                }
            }
        }
        drop(sizes);
        pending().await
    };
    tokio::select! {
        biased;
        result = output => result,
        result = input => result,
        result = resize => result,
    }
}
