use super::*;
use objc2_app_kit::NSWorkspace;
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
    let url = NSURL::URLWithString(&NSString::from_str(&issued.url)).ok_or_else(unavailable)?;
    NSWorkspace::sharedWorkspace()
        .openURL(&url)
        .then_some(())
        .ok_or_else(unavailable)
}
