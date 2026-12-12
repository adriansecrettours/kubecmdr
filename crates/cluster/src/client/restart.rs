use super::{failure, invalid, send_failure, Body, Cluster};
use crate::policy::{denied, Read};
use http::Request;
use k8s_openapi::chrono::{DateTime, SecondsFormat, Utc};
use kubecmdr_core::{KResult, ObjectRef};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime};

const RESTART: &str = "kubectl.kubernetes.io/restartedAt";

impl Cluster {
    // Both requests use the current identity. Never replay a restart on a lost response.
    async fn restart_json(&self, mut request: Request<Body>) -> KResult<Value> {
        let cancel = self.target.child_token();
        let send = async {
            self.authenticate(&mut request).await?;
            if cancel.is_cancelled() {
                return Err(failure(0));
            }
            self.client.send(request).await.map_err(send_failure)
        };
        let response = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(failure(0)),
            result = tokio::time::timeout(Duration::from_secs(45), send) => result.map_err(|_| failure(0))??,
        };
        if !response.status().is_success() {
            return Err(failure(response.status().as_u16()));
        }
        self.json_body(response.into_body(), 8 * 1024 * 1024).await
    }

    async fn restart_target(&self, object: &ObjectRef) -> KResult<(String, bool)> {
        let kind = self.selected(object)?;
        let ns = object.namespace.as_deref().ok_or_else(denied)?;
        if kind.group != "apps"
            || kind.version != "v1"
            || kind.kind != "Deployment"
            || kind.plural != "deployments"
            || !kind.namespaced
        {
            return Err(denied());
        }
        let path = Read::Object(&kind, Some(ns), &object.name).path()?;
        let review = json!({
            "apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview",
            "spec":{"resourceAttributes":{"verb":"patch","group":"apps","version":"v1",
                "resource":"deployments","namespace":ns,"name":object.name}}
        });
        let request = Request::post("/apis/authorization.k8s.io/v1/selfsubjectaccessreviews")
            .header("Content-Type", "application/json")
            .body(review.to_string().into_bytes().into())
            .map_err(|_| invalid())?;
        let response = self.restart_json(request).await?;
        let status = &response["status"];
        let allowed = status["allowed"].as_bool().ok_or_else(invalid)?;
        let denied = match status.get("denied") {
            Some(value) => value.as_bool().ok_or_else(invalid)?,
            None => false,
        };
        Ok((path, allowed && !denied))
    }

    pub async fn check_deployment_restart(&self, object: &ObjectRef) -> KResult<bool> {
        Ok(self.restart_target(object).await?.1)
    }

    pub async fn restart_deployment(&self, object: &ObjectRef) -> KResult<()> {
        let (path, allowed) = self.restart_target(object).await?;
        if !allowed {
            return Err(failure(403));
        }
        let stamp =
            DateTime::<Utc>::from(SystemTime::now()).to_rfc3339_opts(SecondsFormat::Nanos, true);
        // UID is immutable. A same-name replacement will reject this merge patch.
        let patch = json!({"metadata":{"uid":object.uid},
            "spec":{"template":{"metadata":{"annotations":{(RESTART):stamp}}}}});
        let request = Request::patch(&path)
            .header("Content-Type", "application/merge-patch+json")
            .body(patch.to_string().into_bytes().into())
            .map_err(|_| invalid())?;
        let result = self.restart_json(request).await?;
        let meta = &result["metadata"];
        if meta["uid"] != object.uid
            || meta["name"] != object.name
            || meta["namespace"].as_str() != object.namespace.as_deref()
            || result["spec"]["template"]["metadata"]["annotations"][RESTART] != stamp
        {
            return Err(invalid());
        }
        Ok(())
    }
}
