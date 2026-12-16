use kubecmdr_core::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy)]
pub enum Profile {
    Desktop,
    LocalServer,
}
impl Profile {
    pub fn service(self) -> &'static str {
        match self {
            Self::Desktop => "app.kubecmdr.desktop",
            Self::LocalServer => "app.kubecmdr.local-server",
        }
    }
    pub fn path(self, home: &Path) -> PathBuf {
        let base = if cfg!(windows) {
            "AppData/Local/kubecmdr"
        } else {
            "Library/Application Support/kubecmdr"
        };
        home.join(base).join(self.service()).join("profile.json")
    }
    pub fn load(self, home: &Path) -> KResult<References> {
        match std::fs::read(self.path(home)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| failure()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(References::default()),
            Err(_) => Err(failure()),
        }
    }
    pub fn save(self, home: &Path, refs: &References) -> KResult<()> {
        save_json(&self.path(home), refs)
    }
}

fn save_json(path: &Path, value: &impl Serialize) -> KResult<()> {
    let dir = path.parent().unwrap();
    std::fs::create_dir_all(dir).map_err(|_| failure())?;
    let file = tempfile::NamedTempFile::new_in(dir).map_err(|_| failure())?;
    serde_json::to_writer(&file, value).map_err(|_| failure())?;
    file.persist(path).map_err(|_| failure())?;
    Ok(())
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Layout {
    open: Option<bool>,
    sidebar: Option<u16>,
    overlay: Option<u16>,
    details: Option<u16>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LayoutChange {
    Open(bool),
    Sidebar(Option<u16>),
    Overlay(Option<u16>),
    Details(Option<u16>),
}

// Keep cosmetic preferences independent of connection and account data.
pub struct LocalLayout {
    path: PathBuf,
    value: std::sync::Mutex<Layout>,
}

impl LocalLayout {
    pub fn load(home: &Path) -> Self {
        let path = Profile::LocalServer
            .path(home)
            .with_file_name("layout.json");
        let value = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            path,
            value: std::sync::Mutex::new(value),
        }
    }

    pub fn snapshot(&self) -> Layout {
        *self.value.lock().unwrap()
    }

    pub fn update(&self, change: LayoutChange) -> KResult<()> {
        let mut current = self.value.lock().unwrap();
        let mut next = *current;
        match change {
            LayoutChange::Open(open) => next.open = Some(open),
            LayoutChange::Sidebar(width) => next.sidebar = width,
            LayoutChange::Overlay(width) => next.overlay = width,
            LayoutChange::Details(height) => next.details = height,
        }
        if [next.sidebar, next.overlay]
            .into_iter()
            .flatten()
            .any(|w| !(1..=520).contains(&w))
            || next.details == Some(0)
        {
            return Err(AppError::new(
                "invalidLayout",
                "settings",
                "Invalid panel size.",
                false,
            ));
        }
        save_json(&self.path, &next)?;
        *current = next;
        Ok(())
    }
}

fn failure() -> AppError {
    AppError::new(
        "profile",
        "settings",
        "Could not access local settings.",
        false,
    )
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct References {
    #[serde(rename = "volumeHelperImage", skip_serializing_if = "Option::is_none")]
    pub volume_helper_image: Option<String>,
    pub kubeconfigs: Vec<PathBuf>,
    pub accounts: Vec<GoogleReference>,
    pub oauth_client: Option<PathBuf>,
    pub adc: Option<PathBuf>,
    pub saved: Vec<ConnectionReference>,
    pub oidc_accounts: std::collections::BTreeMap<String, AccountId>,
    pub oidc_consent: std::collections::BTreeMap<String, (bool, u64)>,
    pub oidc_directories: std::collections::BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GoogleReference {
    pub account: AccountRef,
    pub subject: String,
    #[serde(default)]
    pub path: Option<PathBuf>,
    #[serde(default)]
    pub client_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct ConnectionReference {
    pub label: String,
    pub target: SavedTarget,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub enum SavedTarget {
    Local {
        path: PathBuf,
        context: String,
    },
    Google {
        account: AccountId,
        project: String,
        location: String,
        cluster: String,
        endpoint: Endpoint,
    },
}
impl Profile {
    // Lock a stable sibling file because saves replace the settings inode.
    pub(crate) fn lock(self, home: &Path) -> KResult<std::fs::File> {
        let path = self.path(home).with_extension("lock");
        std::fs::create_dir_all(path.parent().unwrap()).map_err(|_| failure())?;
        let lock = std::fs::File::options()
            .create(true)
            .write(true)
            .truncate(false)
            .open(path)
            .map_err(|_| failure())?;
        lock.lock().map_err(|_| failure())?;
        Ok(lock)
    }
    pub(crate) fn update<T>(
        self,
        home: &Path,
        f: impl FnOnce(&mut References) -> KResult<T>,
    ) -> KResult<T> {
        let _guard = self.lock(home)?;
        let mut refs = self.load(home)?;
        let result = f(&mut refs)?;
        self.save(home, &refs)?;
        Ok(result)
    }
}
