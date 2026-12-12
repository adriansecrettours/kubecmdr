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

pub fn run() {
    tauri::Builder::default()
        .menu(|app| {
            use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem};
            let menu = Menu::default(app)?;
            // Tauri puts About first under the application menu on macOS.
            // AppKit displays the credits field in a scrollable text area.
            if let Some(submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
                let metadata = AboutMetadata {
                    name: Some(app.package_info().name.clone()),
                    version: Some(app.package_info().version.to_string()),
                    copyright: app.config().bundle.copyright.clone(),
                    credits: Some(include_str!("../../LICENSE").to_owned()),
                    ..Default::default()
                };
                let about = PredefinedMenuItem::about(app, None, Some(metadata))?;
                submenu.remove_at(0)?;
                submenu.insert(&about, 0)?;
            }
            Ok(menu)
        })
        .setup(|app| {
            app.manage(Desktop::new(&app.path().home_dir()?)?);
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<Desktop>().close();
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
