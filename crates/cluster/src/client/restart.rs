use super::{failure, invalid, send_failure, Body, Cluster};
use crate::policy::{denied, Read};
use http::Request;
use k8s_openapi::chrono::{DateTime, SecondsFormat, Utc};
use kubecmdr_core::{KResult, ObjectRef};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime};

const RESTART: &str = "kubectl.kubernetes.io/restartedAt";

impl Cluster {
    // Use the current identity and never replay a write after a lost response.
    async fn deployment_json(&self, mut request: Request<Body>) -> KResult<Value> {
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

    fn deployment_path(&self, object: &ObjectRef) -> KResult<String> {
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
        Read::Object(&kind, Some(ns), &object.name).path()
    }

    async fn deployment_access(
        &self,
        object: &ObjectRef,
        verb: &str,
        scale: bool,
    ) -> KResult<bool> {
        self.deployment_path(object)?;
        let mut review = json!({
            "apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview",
            "spec":{"resourceAttributes":{"verb":verb,"group":"apps","version":"v1",
                "resource":"deployments","namespace":object.namespace,"name":object.name}}
        });
        if scale {
            review["spec"]["resourceAttributes"]["subresource"] = json!("scale");
        }
        let request = Request::post("/apis/authorization.k8s.io/v1/selfsubjectaccessreviews")
            .header("Content-Type", "application/json")
            .body(review.to_string().into_bytes().into())
            .map_err(|_| invalid())?;
        let response = self.deployment_json(request).await?;
        let status = &response["status"];
        let allowed = status["allowed"].as_bool().ok_or_else(invalid)?;
        let denied = match status.get("denied") {
            Some(value) => value.as_bool().ok_or_else(invalid)?,
            None => false,
        };
        Ok(allowed && !denied)
    }

    pub async fn check_deployment_restart(&self, object: &ObjectRef) -> KResult<bool> {
        self.deployment_access(object, "patch", false).await
    }

    pub async fn restart_deployment(&self, object: &ObjectRef) -> KResult<()> {
        let path = self.deployment_path(object)?;
        if !self.check_deployment_restart(object).await? {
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
        let result = self.deployment_json(request).await?;
        if !matches_target(object, &result)
            || result["spec"]["template"]["metadata"]["annotations"][RESTART] != stamp
        {
            return Err(invalid());
        }
        Ok(())
    }

    pub async fn check_deployment_scale(&self, object: &ObjectRef) -> KResult<bool> {
        Ok(self.deployment_access(object, "get", true).await?
            && self.deployment_access(object, "update", true).await?)
    }

    pub async fn check_deployment_delete(&self, object: &ObjectRef) -> KResult<bool> {
        self.deployment_access(object, "delete", false).await
    }

    pub async fn read_deployment_scale(&self, object: &ObjectRef) -> KResult<(i32, String)> {
        let path = format!("{}/scale", self.deployment_path(object)?);
        let request = Request::get(&path)
            .body(Body::empty())
            .map_err(|_| invalid())?;
        scale_result(object, &self.deployment_json(request).await?)
    }

    pub async fn scale_deployment(
        &self,
        object: &ObjectRef,
        replicas: i32,
        version: &str,
    ) -> KResult<()> {
        if replicas < 0 || version.trim().is_empty() {
            return Err(denied());
        }
        let path = format!("{}/scale", self.deployment_path(object)?);
        if !self.deployment_access(object, "update", true).await? {
            return Err(failure(403));
        }
        let scale = json!({
            "apiVersion":"autoscaling/v1","kind":"Scale",
            "metadata":{"name":object.name,"namespace":object.namespace,"uid":object.uid,"resourceVersion":version},
            "spec":{"replicas":replicas}
        });
        let request = Request::put(&path)
            .header("Content-Type", "application/json")
            .body(scale.to_string().into_bytes().into())
            .map_err(|_| invalid())?;
        if scale_result(object, &self.deployment_json(request).await?)?.0 != replicas {
            return Err(invalid());
        }
        Ok(())
    }

    pub async fn delete_deployment(&self, object: &ObjectRef) -> KResult<()> {
        let path = self.deployment_path(object)?;
        if !self.check_deployment_delete(object).await? {
            return Err(failure(403));
        }
        let options = json!({"apiVersion":"v1","kind":"DeleteOptions",
            "preconditions":{"uid":object.uid},"propagationPolicy":"Background"});
        let request = Request::delete(&path)
            .header("Content-Type", "application/json")
            .body(options.to_string().into_bytes().into())
            .map_err(|_| invalid())?;
        let result = self.deployment_json(request).await?;
        if (result["kind"] == "Status" && result["status"] == "Success")
            || (result["kind"] == "Deployment" && matches_target(object, &result))
        {
            Ok(())
        } else {
            Err(invalid())
        }
    }
}

fn matches_target(object: &ObjectRef, result: &Value) -> bool {
    let meta = &result["metadata"];
    meta["uid"] == object.uid
        && meta["name"] == object.name
        && meta["namespace"].as_str() == object.namespace.as_deref()
}

fn scale_result(object: &ObjectRef, result: &Value) -> KResult<(i32, String)> {
    if !matches_target(object, result) {
        return Err(failure(409));
    }
    // Kubernetes can omit the zero-valued replicas field in a ScaleSpec.
    let spec = result["spec"].as_object().ok_or_else(invalid)?;
    let replicas = spec
        .get("replicas")
        .map_or(Some(0), Value::as_u64)
        .and_then(|n| i32::try_from(n).ok())
        .ok_or_else(invalid)?;
    let version = result["metadata"]["resourceVersion"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(invalid)?;
    Ok((replicas, version.to_owned()))
}
