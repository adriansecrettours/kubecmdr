mod commands;
mod shell;
mod volume;

use kubecmdr_core::*;
use kubecmdr_engine::Engine;
use kubecmdr_local::{LocalHost, Profile};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::Manager;

pub struct Desktop {
    host: LocalHost,
    engine: Arc<Engine>,
    owner: SessionId,
    login: Mutex<Option<LoginAttempt>>,
    volumes: Mutex<volume::Windows>,
    streams: Mutex<HashMap<SubscriptionId, commands::Stream>>,
}

impl Desktop {
    pub fn new(home: &Path) -> KResult<Self> {
        let mut host = LocalHost::new(Profile::Desktop, home)?;
        if let Some(json) = option_env!("KUBECMDR_DESKTOP_OAUTH_JSON") {
            host = host.with_desktop_client(json);
        }
        Self::from_host(host, home)
    }
    fn from_host(host: LocalHost, home: &Path) -> KResult<Self> {
        let engine = Arc::new(Engine::default());
        let image = Profile::Desktop
            .load(home)?
            .volume_helper_image
            .as_deref()
            .map(kubecmdr_engine::HelperImage::parse)
            .transpose()?
            .unwrap_or_default();
        let owner = engine.register_with_volume(
            host.registry()?,
            true,
            true,
            kubecmdr_engine::VolumePolicy::Local { image },
        );
        Ok(Self {
            host,
            engine,
            owner,
            login: Mutex::default(),
            streams: Mutex::default(),
            volumes: Mutex::default(),
        })
    }
    pub async fn call(&self, command: Command) -> KResult<Reply> {
        if let Command::SignInCancel { attempt } = command {
            self.login.lock().unwrap().take_if(|a| a.id == attempt);
        }
        let mut reply = self.engine.call(self.owner, command).await?;
        if let Reply::SignInStart { attempt } = &mut reply {
            *self.login.lock().unwrap() = Some(LoginAttempt {
                id: attempt.id,
                url: std::mem::take(&mut attempt.url),
            });
        }
        Ok(reply)
    }
    pub fn close(&self) {
        self.engine.expire(self.owner);
        self.streams.lock().unwrap().clear();
        self.login.lock().unwrap().take();
    }
}

#[cfg(target_os = "macos")]
fn show_about(app: &tauri::AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("about") {
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }

    tauri::WebviewWindowBuilder::new(app, "about", tauri::WebviewUrl::default())
        .title("About kubecmdr")
        .inner_size(800., 700.)
        .min_inner_size(340., 300.)
        .center()
        .build()?;
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| {
            use tauri::menu::{Menu, MenuItem};
            let menu = Menu::default(app)?;
            // Tauri puts About first under the application menu on macOS.
            if let Some(submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
                let about = MenuItem::with_id(app, "about", "About kubecmdr", true, None::<&str>)?;
                submenu.remove_at(0)?;
                submenu.insert(&about, 0)?;
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id() == "about" {
                if let Err(error) = show_about(app) {
                    eprintln!("Could not open About kubecmdr: {error}");
                }
            }
        });
    builder
        .setup(|app| {
            app.manage(Desktop::new(&app.path().home_dir()?)?);
            Ok(())
        })
        .on_window_event(|window, event| {
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            if window.label().starts_with("volume-") {
                window.state::<Desktop>().close_volume(window.label());
            }
            if window.label() == "main" {
                for (label, child) in window.webview_windows() {
                    if label.starts_with("volume-") {
                        let _ = child.destroy();
                    }
                }
                window.state::<Desktop>().close();
                if let Some(about) = window.get_webview_window("about") {
                    let _ = about.destroy();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            volume::open_volume,
            volume::control_volume,
            volume::deliver_volume,
            volume::receive_volume,
            volume::volume_call,
            volume::volume_subscribe,
            volume::volume_advance,
            volume::volume_cancel,
            commands::call,
            commands::evaluate,
            commands::subscribe,
            commands::advance,
            commands::cancel,
            shell::open_sign_in,
            shell::oauth_status,
            shell::reset_oauth_client,
            #[cfg(target_os = "macos")]
            shell::open_forward,
            shell::pick_file
        ])
        .run(tauri::generate_context!())
        .expect("Could not run kubecmdr");
}

#[cfg(test)]
#[path = "../../crates/engine/tests/support/files.rs"]
mod files;

#[cfg(test)]
#[tokio::test]
async fn files_desktop_forwarding() {
    use tauri::ipc::Channel;
    use tokio::time::{timeout, Duration};
    let home = tempfile::tempdir().unwrap();
    let cluster = files::start().await;
    cluster.kubeconfig(home.path());
    let app = Desktop::new(home.path()).unwrap();
    let Reply::Sources { sources, .. } = app.call(Command::Sources).await.unwrap() else {
        panic!()
    };
    let Reply::Connected { connection, .. } = app
        .call(Command::Connect {
            selection: Selection::Local {
                source: sources[0].id,
                context: "demo".into(),
            },
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    let Reply::Kinds { kinds, .. } = app.call(Command::Kinds { connection }).await.unwrap() else {
        panic!()
    };
    let subscribe = || {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let channel = Channel::new(move |body| {
            tx.send(body.deserialize().unwrap()).unwrap();
            Ok(())
        });
        let id = app.subscribe(
            Subscription::PodFiles {
                object: ObjectRef {
                    view: View {
                        connection,
                        resource: kinds[0].id,
                        namespace: Some("prod".into()),
                        generation: 1,
                    },
                    name: "api".into(),
                    namespace: Some("prod".into()),
                    uid: "old".into(),
                },
                container: "worker".into(),
                path: "/private".into(),
                action: FileAction::List,
            },
            channel,
        );
        (id, rx)
    };
    let check_error = async |code: &str| {
        let (id, mut rx) = subscribe();
        assert!(rx.try_recv().is_err());
        app.advance(id).unwrap();
        let packet = timeout(Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(packet["error"]["code"], code);
        assert!(!packet.to_string().contains("private"));
        app.cancel(id);
    };
    check_error("filesDisabled").await;
    assert_eq!(cluster.exec_count(), 0);
    assert!(matches!(
        app.call(Command::FileAccess {
            connection,
            enable: true
        })
        .await
        .unwrap(),
        Reply::FileAccess { enabled: true, .. }
    ));
    check_error("filesExecDenied").await;
    let (id, mut rx) = subscribe();
    app.advance(id).unwrap();
    files::wait_for_marker(&cluster.trace, "pending").await;
    assert_eq!(cluster.exec_count(), 2);
    app.cancel(id);
    files::wait_for_marker(&cluster.trace, "closed").await;
    assert!(rx.recv().await.is_none());
    assert_eq!(app.advance(id).unwrap_err().code, "closed");
    app.close();
}

#[test]
fn volume_window_once_and_only_for_its_label() {
    let mut windows = volume::Windows::default();
    let label = windows.reserve(tauri::ipc::Channel::new(|_| Ok(())));
    assert!(windows.receive("main").is_err());
    assert!(windows.receive(&label).is_ok());
    assert!(windows.receive(&label).is_err());
    assert!(windows.remove(&label).is_some());
    assert!(windows.remove(&label).is_none());
    assert!(windows.receive(&label).is_err());
}

#[cfg(all(test, any(target_os = "macos", windows)))]
#[path = "../../crates/local/tests/support/oidc.rs"]
mod oidc;

#[cfg(all(test, any(target_os = "macos", windows)))]
#[tokio::test]
async fn oidc_hosts_desktop() {
    let f = oidc::Fixture::new().await;
    let desktop = Desktop::from_host(f.host(Profile::Desktop), f.home.path()).unwrap();
    let call = async |_: bool, cmd| match desktop.call(serde_json::from_value(cmd).unwrap()).await {
        Ok(reply) => serde_json::to_value(reply).unwrap(),
        Err(error) => serde_json::to_value(error).unwrap(),
    };
    f.exercise(Profile::Desktop, call, false).await;
    desktop.close();
}
