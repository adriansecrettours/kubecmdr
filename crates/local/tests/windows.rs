#![cfg(windows)]

use kubecmdr_core::AccountId;
use kubecmdr_local::{Keychain, Profile, WindowsKeychain};

#[test]
fn credential_roundtrip() {
    let desktop = WindowsKeychain(Profile::Desktop);
    let server = WindowsKeychain(Profile::LocalServer);
    let id = AccountId::new();
    desktop.put(id, b"test").unwrap();
    assert_eq!(desktop.get(id).unwrap(), b"test");
    assert!(server.get(id).is_err());
    desktop.delete(id).unwrap();
    desktop.delete(id).unwrap();
    assert!(desktop.get(id).is_err());
}
