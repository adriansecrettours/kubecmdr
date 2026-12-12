mod commands;
mod shell;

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
    streams: Mutex<HashMap<SubscriptionId, commands::Stream>>,
}

impl Desktop {
    pub fn new(home: &Path) -> KResult<Self> {
        let host = LocalHost::new(Profile::Desktop, home)?;
        let engine = Arc::new(Engine::default());
        let owner = engine.register(host.registry()?);
        Ok(Self {
            host,
            engine,
            owner,
            login: Mutex::default(),
            streams: Mutex::default(),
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
        .inner_size(490., 490.)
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
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Desktop>().close();
                if let Some(about) = window.get_webview_window("about") {
                    let _ = about.destroy();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::call,
            commands::evaluate,
            commands::subscribe,
            commands::advance,
            commands::cancel,
            shell::open_sign_in,
            shell::pick_file
        ])
        .run(tauri::generate_context!())
        .expect("Could not run kubecmdr");
}
