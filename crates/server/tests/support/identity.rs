use super::Exchange;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use kubecmdr_core::KResult;
use rsa::{
    sha2::{Digest, Sha256},
    traits::PublicKeyParts,
    Pkcs1v15Sign, RsaPrivateKey,
};
use serde_json::{json, Value};
use std::{sync::OnceLock, time::SystemTime};
pub struct TestGoogle;
#[async_trait::async_trait]
impl Exchange for TestGoogle {
    async fn exchange(&self, code: &str, _verifier: &str) -> KResult<(Value, Value)> {
        static KEY: OnceLock<RsaPrivateKey> = OnceLock::new();
        let key = KEY.get_or_init(|| RsaPrivateKey::new(&mut rand::rngs::OsRng, 2048).unwrap());
        let (who, nonce) = code.split_once('.').unwrap();
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let mut claims = json!({
            "iss":"https://accounts.google.com", "sub":who,
            "email":format!("{who}@example.org"), "email_verified":true,
            "aud":"example.apps.googleusercontent.com", "exp":now+3600,
            "iat":now, "nonce":nonce
        });
        match who {
            "short" => claims["email"] = json!("alice@example.org"),
            "unverified" => {
                claims["email"] = json!("alice@example.org");
                claims["email_verified"] = json!(false)
            }
            "iss" | "nonce" | "aud" | "exp" | "signature" => {
                claims["email"] = json!("alice@example.org");
                if who == "exp" {
                    claims[who] = json!(1)
                } else if who != "signature" {
                    claims[who] = json!("https://wrong.test")
                }
            }
            _ => {}
        }
        let payload = format!(
            "{}.{}",
            B64.encode(br#"{"alg":"RS256","kid":"test"}"#),
            B64.encode(claims.to_string())
        );
        let mut sig = key
            .sign(Pkcs1v15Sign::new::<Sha256>(), &Sha256::digest(&payload))
            .unwrap();
        if who == "signature" {
            sig[0] ^= 1
        }
        Ok((
            json!({
                "id_token":format!("{payload}.{}",B64.encode(sig)),
                "access_token":"synthetic", "expires_in":3600,
                "refresh_token":(who!="short").then_some("synthetic")
            }),
            json!({"keys":[{
                "kty":"RSA","use":"sig","alg":"RS256","kid":"test",
                "n":B64.encode(key.n().to_bytes_be()),"e":B64.encode(key.e().to_bytes_be())
            }]}),
        ))
    }
}
