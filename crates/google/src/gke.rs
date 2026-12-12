use crate::{
    policy::{denied, label},
    GoogleProvider,
};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use kubecmdr_core::*;
use rustls::{
    pki_types::{pem::PemObject, CertificateDer},
    RootCertStore,
};
use serde_json::Value;
use url::Url;

fn ca(cluster: &Value) -> KResult<Trust> {
    let invalid = || {
        AppError::new(
            "invalid_ca",
            "connect",
            "Missing or invalid GKE cluster CA.",
            false,
        )
    };
    let pem = STANDARD
        .decode(
            cluster["masterAuth"]["clusterCaCertificate"]
                .as_str()
                .ok_or_else(invalid)?,
        )
        .map_err(|_| invalid())?;
    let cert = CertificateDer::from_pem_slice(&pem).map_err(|_| invalid())?;
    RootCertStore::empty().add(cert).map_err(|_| invalid())?;
    Ok(Trust::CaPem(pem))
}
impl GoogleProvider {
    fn check(&self, id: AccountId) -> KResult<()> {
        if id == self.account.id {
            Ok(())
        } else {
            Err(denied())
        }
    }
    fn endpoint<'a>(&self, c: &'a Value, choice: Endpoint) -> Option<&'a str> {
        let config = &c["controlPlaneEndpointsConfig"];
        match choice {
            Endpoint::Dns => {
                let dns = &config["dnsEndpointConfig"];
                dns["endpoint"]
                    .as_str()
                    .filter(|s| dns["allowExternalTraffic"] == true && self.policy.dns(s))
            }
            Endpoint::Ip => {
                let ip = &config["ipEndpointsConfig"];
                // Legacy clusters expose only Cluster.endpoint.
                if !config.is_null() && ip["enabled"] != true {
                    return None;
                }
                c["endpoint"]
                    .as_str()
                    .filter(|s| self.policy.ip(s).is_some())
            }
        }
    }
    pub async fn clusters(&self, project: &str) -> KResult<ClusterPage> {
        if !self.policy.project(project) {
            return Err(denied());
        }
        let url = Url::parse(&format!(
            "https://container.googleapis.com/v1/projects/{project}/locations/-/clusters"
        ))
        .map_err(|_| denied())?;
        let body = self.request(url, "clusters").await?;
        let mut clusters = vec![];
        for c in body["clusters"].as_array().into_iter().flatten() {
            let name = c["name"].as_str().filter(|s| label(s)).ok_or_else(denied)?;
            let location = c["location"]
                .as_str()
                .filter(|s| label(s))
                .ok_or_else(denied)?;
            clusters.push(ClusterInfo {
                project: project.into(),
                name: name.into(),
                status: c["status"].as_str().unwrap_or("UNKNOWN").into(),
                location: location.into(),
                endpoints: [Endpoint::Dns, Endpoint::Ip]
                    .into_iter()
                    .filter(|&e| self.endpoint(c, e).is_some())
                    .collect(),
            });
        }
        let unreachable = body["missingZones"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect();
        Ok(ClusterPage {
            clusters,
            unreachable,
        })
    }
}
#[async_trait]
impl Provider for GoogleProvider {
    async fn accounts(&self) -> KResult<Vec<AccountRef>> {
        Ok(vec![self.account.clone()])
    }
    async fn projects(&self, id: AccountId) -> KResult<Vec<Project>> {
        self.check(id)?;
        self.projects().await
    }
    async fn clusters(&self, id: AccountId, project: &str) -> KResult<ClusterPage> {
        self.check(id)?;
        self.clusters(project).await
    }
    async fn resolve(&self, selection: &Selection) -> KResult<Target> {
        let Selection::Google {
            account,
            project,
            location,
            cluster,
            endpoint,
        } = selection
        else {
            return Err(denied());
        };
        self.check(*account)?;
        if !self.policy.project(project) || !label(location) || !label(cluster) {
            return Err(denied());
        }
        let path = format!("projects/{project}/locations/{location}/clusters/{cluster}");
        let url = Url::parse(&format!("https://container.googleapis.com/v1/{path}"))
            .map_err(|_| denied())?;
        let c = self.request(url, "connect").await?;
        if c["location"] != *location || c["name"] != *cluster {
            return Err(denied());
        }
        let host = self.endpoint(&c, *endpoint).ok_or_else(denied)?;
        let trust = match endpoint {
            Endpoint::Dns => Trust::System,
            Endpoint::Ip => {
                let trust = ca(&c)?;
                let ip = self.policy.ip(host).ok_or_else(denied)?;
                if ip.is_private() && !self.cloud.private_route(ip).await {
                    return Err(AppError::new(
                        "private_route",
                        "connect",
                        "Private GKE endpoint unreachable. Check VPN or network routing.",
                        true,
                    ));
                }
                trust
            }
        };
        let mut target = Target::new(
            &format!("https://{host}"),
            trust,
            Auth::Credential(self.credential.clone()),
        )?;
        target.history = Some(std::sync::Arc::new(crate::monitoring::Monitoring {
            provider: self.clone(),
            project: project.clone(),
            location: location.clone(),
            cluster: cluster.clone(),
        }));
        Ok(target)
    }
}
