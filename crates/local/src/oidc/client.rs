use super::{store::Grant, OidcBinding};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use kubecmdr_core::{AppError, KResult};
use openidconnect::{
    core::{
        CoreIdToken, CoreIdTokenVerifier, CoreJsonWebKey, CoreJsonWebKeySet,
        CoreJwsSigningAlgorithm,
    },
    ClientId, IssuerUrl, JsonWebKey, JsonWebKeyAlgorithm, JsonWebKeyUse, JwsSigningAlgorithm,
    Nonce, NonceVerifier, PkceCodeChallenge,
};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use std::{error::Error, time::Duration};
use url::Url;

fn invalid() -> AppError {
    AppError::new(
        "oidcIssuer",
        "credentials",
        "Check the OIDC issuer, TLS certificates and client settings.",
        false,
    )
}

fn temporary() -> AppError {
    AppError::new(
        "oidcTemporary",
        "credentials",
        "Could not contact the OIDC provider. Try again.",
        true,
    )
}

pub(super) fn login_required() -> AppError {
    AppError::new(
        "oidcLogin",
        "credentials",
        "Sign in again or renew OIDC credentials externally.",
        false,
    )
}

fn network(error: reqwest::Error) -> AppError {
    let mut cause = error.source();
    while let Some(e) = cause {
        if e.is::<rustls::Error>() {
            return invalid();
        }
        // hyper-rustls wraps the TLS error in nested I/O errors. Calling
        // source() directly on an I/O error skips its wrapped value.
        cause = match e.downcast_ref::<std::io::Error>() {
            Some(io) => io.get_ref().map(|inner| inner as &dyn Error),
            None => e.source(),
        };
    }
    temporary()
}

fn transport(b: &OidcBinding) -> KResult<Client> {
    let mut builder = Client::builder()
        .use_rustls_tls()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(10));
    if let Some(pem) = &b.issuer_ca {
        builder = builder.tls_built_in_root_certs(false);
        for cert in reqwest::Certificate::from_pem_bundle(pem).map_err(|_| invalid())? {
            builder = builder.add_root_certificate(cert);
        }
    }
    builder.build().map_err(|_| invalid())
}

async fn request<T: DeserializeOwned>(request: RequestBuilder) -> KResult<T> {
    let mut response = request.send().await.map_err(network)?;
    let status = response.status();
    if status.is_server_error()
        || matches!(
            status,
            StatusCode::TOO_MANY_REQUESTS | StatusCode::REQUEST_TIMEOUT
        )
    {
        return Err(temporary());
    }
    if status.is_redirection() {
        return Err(invalid());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if body.len() + chunk.len() > 1024 * 1024 {
            return Err(invalid());
        }
        body.extend_from_slice(&chunk);
    }
    #[derive(Deserialize)]
    struct Failure {
        error: String,
    }
    if let Ok(failure) = serde_json::from_slice::<Failure>(&body) {
        return Err(match failure.error.as_str() {
            "invalid_grant" | "access_denied" => login_required(),
            "temporarily_unavailable" | "server_error" => temporary(),
            _ => invalid(),
        });
    }
    if status != StatusCode::OK {
        return Err(invalid());
    }
    serde_json::from_slice(&body).map_err(|_| invalid())
}

fn endpoint(raw: &str) -> KResult<Url> {
    let url = Url::parse(raw).map_err(|_| invalid())?;
    if raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || url.scheme() != "https"
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    id_token_signing_alg_values_supported: Vec<String>,
    token_endpoint_auth_methods_supported: Option<Vec<String>>,
}

// openidconnect accepts JWKs with absent or unparseable coordinates.
// Construct each public key before risking a one-use refresh grant.
fn usable_key(key: &CoreJsonWebKey, alg: &CoreJwsSigningAlgorithm) -> bool {
    use CoreJwsSigningAlgorithm::*;
    if alg.key_type().as_ref() != Some(key.key_type())
        || key.key_use().is_some_and(|u| !u.allows_signature())
        || match key.signing_alg() {
            JsonWebKeyAlgorithm::Unspecified => false,
            JsonWebKeyAlgorithm::Algorithm(a) => a != alg,
            _ => true,
        }
    {
        return false;
    }
    // The parsed JWK's key material is private to the library.
    let Ok(fields) = serde_json::to_value(key) else {
        return false;
    };
    let decode = |name: &str| {
        fields[name]
            .as_str()
            .and_then(|s| URL_SAFE_NO_PAD.decode(s).ok())
            .unwrap_or_default()
    };
    match alg {
        EdDsa if fields["crv"] == "Ed25519" => {
            ed25519_dalek::VerifyingKey::try_from(decode("x").as_slice())
                .is_ok_and(|k| !k.is_weak())
        }
        EcdsaP256Sha256 | EcdsaP384Sha384 => {
            let (x, y) = (decode("x"), decode("y"));
            if x.len() != y.len() {
                return false;
            }
            let point = [&[4][..], &x, &y].concat();
            match alg {
                EcdsaP256Sha256 if fields["crv"] == "P-256" => {
                    p256::PublicKey::from_sec1_bytes(&point).is_ok()
                }
                EcdsaP384Sha384 if fields["crv"] == "P-384" => {
                    p384::PublicKey::from_sec1_bytes(&point).is_ok()
                }
                _ => false,
            }
        }
        RsaSsaPkcs1V15Sha256 | RsaSsaPkcs1V15Sha384 | RsaSsaPkcs1V15Sha512 | RsaSsaPssSha256
        | RsaSsaPssSha384 | RsaSsaPssSha512 => {
            // Keep the existing modulus bounds despite rsa 0.10's wider defaults.
            let (n, e) = (decode("n"), decode("e"));
            if !(256..=512).contains(&n.len()) || !(1..=5).contains(&e.len()) {
                return false;
            }
            rsa::PublicKey::new_with_size_limits(
                rsa::BoxedUint::from_be_slice_vartime(&n),
                rsa::BoxedUint::from_be_slice_vartime(&e),
                2048..=4096,
            )
            .is_ok()
        }
        _ => false,
    }
}

enum Authentication {
    Public,
    Basic(String),
    Post(String),
}

impl Authentication {
    fn select(secret: Option<&str>, methods: Option<&[String]>) -> KResult<Self> {
        let supports = |name: &str| methods.is_none_or(|m| m.iter().any(|s| s == name));
        match secret.filter(|s| !s.is_empty()) {
            Some(s) if supports("client_secret_basic") => Ok(Self::Basic(s.into())),
            Some(s) if supports("client_secret_post") => Ok(Self::Post(s.into())),
            None if supports("none") => Ok(Self::Public),
            _ => Err(invalid()),
        }
    }
}

#[derive(Deserialize)]
struct Tokens {
    id_token: Option<String>,
    refresh_token: Option<String>,
}

pub(crate) struct OidcClient {
    http: Client,
    token: Url,
    authorization: Url,
    client_id: String,
    auth: Authentication,
    verifier: CoreIdTokenVerifier<'static>,
    now: fn() -> DateTime<Utc>,
}

impl OidcClient {
    pub(crate) async fn discover(b: &OidcBinding) -> KResult<Self> {
        Self::discover_with(b, transport(b)?, Utc::now).await
    }

    async fn discover_with(
        b: &OidcBinding,
        http: Client,
        now: fn() -> DateTime<Utc>,
    ) -> KResult<Self> {
        if endpoint(&b.issuer)?.query().is_some() {
            return Err(invalid());
        }
        let url = format!(
            "{}/.well-known/openid-configuration",
            b.issuer.trim_end_matches('/')
        );
        let metadata: Discovery = request(http.get(url)).await?;
        if metadata.issuer != b.issuer {
            return Err(invalid());
        }
        let token = endpoint(&metadata.token_endpoint)?;
        let authorization = endpoint(&metadata.authorization_endpoint)?;
        let auth = Authentication::select(
            b.client_secret.as_deref(),
            metadata.token_endpoint_auth_methods_supported.as_deref(),
        )?;
        let keys: CoreJsonWebKeySet = request(http.get(endpoint(&metadata.jwks_uri)?)).await?;
        // Never allow unsigned tokens or a symmetric MAC using issuer key material.
        let algorithms = metadata
            .id_token_signing_alg_values_supported
            .iter()
            .filter_map(|s| {
                CoreJwsSigningAlgorithm::deserialize(serde_json::Value::String(s.clone())).ok()
            })
            .filter(|alg| alg.key_type().is_some() && !alg.uses_shared_secret())
            .collect::<std::collections::HashSet<_>>();
        let keys = CoreJsonWebKeySet::new(
            keys.keys()
                .iter()
                .filter(|key| algorithms.iter().any(|alg| usable_key(key, alg)))
                .cloned()
                .collect(),
        );
        if keys.keys().is_empty() {
            return Err(invalid());
        }
        let verifier = CoreIdTokenVerifier::new_public_client(
            ClientId::new(b.client_id.clone()),
            IssuerUrl::new(b.issuer.clone()).map_err(|_| invalid())?,
            keys,
        )
        .set_allowed_algs(algorithms)
        .set_time_fn(now)
        // Require an explicit matching azp below for any additional audiences.
        .set_other_audience_verifier_fn(|_| true);
        Ok(Self {
            http,
            token,
            authorization,
            client_id: b.client_id.clone(),
            auth,
            verifier,
            now,
        })
    }

    async fn exchange(&self, mut form: Vec<(&str, &str)>) -> KResult<Tokens> {
        let mut req = self.http.post(self.token.clone());
        match &self.auth {
            Authentication::Basic(secret) => {
                // OAuth Basic uses form encoding before constructing the credentials.
                let encode = |s: &str| {
                    url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>()
                };
                req = req.basic_auth(encode(&self.client_id), Some(encode(secret)));
            }
            Authentication::Public => form.push(("client_id", &self.client_id)),
            Authentication::Post(secret) => {
                form.push(("client_id", &self.client_id));
                form.push(("client_secret", secret));
            }
        }
        request(req.form(&form)).await
    }

    pub(super) fn authorize(
        &self,
        redirect: &str,
        state: &str,
        nonce: &Nonce,
        challenge: &PkceCodeChallenge,
        extra: &[String],
    ) -> KResult<Url> {
        let mut scopes = vec!["openid", "offline_access"];
        for scope in extra {
            if !scopes.contains(&scope.as_str()) {
                scopes.push(scope);
            }
        }
        let mut url = self.authorization.clone();
        let params = [
            ("response_type", "code"),
            ("client_id", &self.client_id),
            ("scope", &scopes.join(" ")),
            ("redirect_uri", redirect),
            ("state", state),
            ("nonce", nonce.secret()),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
        ];
        if url
            .query_pairs()
            .any(|(name, _)| params.iter().any(|(k, _)| name == *k))
        {
            return Err(invalid());
        }
        url.query_pairs_mut().extend_pairs(params);
        Ok(url)
    }

    pub(super) async fn login(
        self,
        code: &str,
        redirect: &str,
        verifier: &str,
        nonce: &Nonce,
    ) -> KResult<Grant> {
        let tokens = self
            .exchange(vec![
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect),
                ("code_verifier", verifier),
            ])
            .await?;
        let id = tokens.id_token.ok_or_else(login_required)?;
        let subject = self.verify(&id, nonce)?;
        Ok(Grant {
            id: Some(id),
            subject: Some(subject),
            acquired: Some((self.now)().timestamp() as u64),
            refresh: tokens.refresh_token.filter(|s| !s.trim().is_empty()),
            recovery: false,
        })
    }

    fn verify(&self, id: &str, nonce: impl NonceVerifier) -> KResult<String> {
        let parsed: CoreIdToken = id.parse().map_err(|_| login_required())?;
        let claims = parsed
            .claims(&self.verifier, nonce)
            .map_err(|_| login_required())?;
        let party = claims.authorized_party();
        if party.is_some_and(|azp| azp.as_str() != self.client_id)
            || (claims.audiences().len() > 1 && party.is_none())
            || claims.subject().as_str().is_empty()
        {
            return Err(login_required());
        }
        Ok(claims.subject().as_str().into())
    }

    pub(crate) async fn refresh(&self, previous: &Grant) -> KResult<Grant> {
        let prior = previous
            .refresh
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(login_required)?;
        let tokens = self
            .exchange(vec![
                ("grant_type", "refresh_token"),
                ("refresh_token", prior),
            ])
            .await?;
        let mut subject = previous
            .subject
            .clone()
            .or_else(|| previous.id.as_deref().and_then(subject_hint));
        let id = tokens.id_token.filter(|s| !s.is_empty());
        if let Some(token) = &id {
            // A refresh does not send a nonce.
            let verified = self.verify(token, |_: Option<&Nonce>| Ok(()))?;
            if subject.as_ref().is_some_and(|s| s != &verified) {
                return Err(login_required());
            }
            subject = Some(verified);
        }
        Ok(Grant {
            recovery: id.is_none(),
            id,
            refresh: tokens
                .refresh_token
                .filter(|s| !s.is_empty())
                .or_else(|| previous.refresh.clone()),
            subject,
            acquired: Some((self.now)().timestamp() as u64),
        })
    }
}

// Imported tokens may already be expired. Use their subject only to restrict
// a verified refresh, never to authenticate a new token.
pub(super) fn subject_hint(id: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Hint {
        sub: String,
    }
    let mut parts = id.split('.');
    parts.next()?;
    let payload = parts.next()?;
    parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let hint: Hint = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    (!hint.sub.is_empty()).then_some(hint.sub)
}

#[cfg(test)]
pub(super) mod tests;
