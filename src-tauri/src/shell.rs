use super::*;
#[cfg(target_os = "macos")]
use objc2_app_kit::NSWorkspace;
#[cfg(target_os = "macos")]
use objc2_foundation::{NSString, NSURL};
use tauri::State;

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum File {
    Kubeconfig,
    Adc,
    OAuth,
}

#[tauri::command]
pub async fn pick_file(app: State<'_, Desktop>, file: File) -> KResult<()> {
    let title = match file {
        File::Kubeconfig => "Choose a trusted kubeconfig",
        File::Adc => "Choose Google Application Default Credentials",
        File::OAuth => "Choose a Google Desktop OAuth client configuration",
    };
    let Some(choice) = rfd::AsyncFileDialog::new()
        .set_title(title)
        .pick_file()
        .await
    else {
        return Ok(());
    };
    match file {
        File::Kubeconfig => app.host.add_kubeconfig(choice.path()).map(|_| ()),
        File::Adc => app.host.set_adc(choice.path()),
        File::OAuth => app.host.set_oauth_client(choice.path()),
    }
}

#[tauri::command]
pub fn open_sign_in(app: State<'_, Desktop>, attempt: AttemptId) -> KResult<()> {
    let unavailable =
        || AppError::new("sign_in", "browser", "Could not open Google Sign-In.", true);
    let issued = app
        .login
        .lock()
        .unwrap()
        .take_if(|a| a.id == attempt)
        .filter(|a| {
            a.url
                .starts_with("https://accounts.google.com/o/oauth2/v2/auth?")
        })
        .ok_or_else(unavailable)?;
    open_browser(&issued.url)
        .then_some(())
        .ok_or_else(unavailable)
}

#[cfg(target_os = "macos")]
fn open_browser(url: &str) -> bool {
    NSURL::URLWithString(&NSString::from_str(url))
        .is_some_and(|url| NSWorkspace::sharedWorkspace().openURL(&url))
}

#[cfg(windows)]
fn open_browser(url: &str) -> bool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let url: Vec<u16> = url.encode_utf16().chain([0]).collect();
    // SAFETY: the validated HTTPS URL stays NUL-terminated for the call.
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            windows_sys::core::w!("open"),
            url.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    result as isize > 32
}

#[tauri::command]
pub fn oauth_status(app: State<'_, Desktop>) -> KResult<(bool, bool, bool)> {
    app.host.oauth_status()
}

#[tauri::command]
pub fn reset_oauth_client(app: State<'_, Desktop>) -> KResult<()> {
    app.host.reset_oauth_client()
}

#[cfg(target_os = "macos")]
fn forward_url(scheme: Scheme, local: u16) -> Option<String> {
    let protocol = match scheme {
        Scheme::Http => "http",
        Scheme::Https => "https",
        Scheme::Tcp => return None,
    };
    (local != 0).then(|| format!("{protocol}://127.0.0.1:{local}"))
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn open_forward(
    app: State<'_, Desktop>,
    connection: ConnectionId,
    id: ForwardId,
) -> KResult<()> {
    let unavailable = || {
        AppError::new(
            "forwardOpen",
            "browser",
            "Could not open this forward.",
            true,
        )
    };
    let Reply::Forwards { items, .. } = app.call(Command::ListForwards { connection }).await?
    else {
        return Err(unavailable());
    };
    let address = items
        .into_iter()
        .find(|f| f.id == id && matches!(f.status, ForwardStatus::Active))
        .and_then(|f| forward_url(f.scheme, f.local))
        .ok_or_else(unavailable)?;
    open_browser(&address).then_some(()).ok_or_else(unavailable)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn only_web_schemes_with_assigned_ports_can_open() {
        assert_eq!(forward_url(Scheme::Tcp, 80), None);
        assert_eq!(forward_url(Scheme::Https, 0), None);
        assert_eq!(forward_url(Scheme::Http, 1).unwrap(), "http://127.0.0.1:1");
        assert_eq!(
            forward_url(Scheme::Https, 65535).unwrap(),
            "https://127.0.0.1:65535"
        );
    }
}
