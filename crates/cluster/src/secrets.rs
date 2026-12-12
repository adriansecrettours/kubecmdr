use crate::{
    client::{failure, invalid},
    policy::{denied, Read},
    Cluster,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use kubecmdr_core::{KResult, Kind, ObjectRef};
use serde_json::{json, Value};

pub(crate) fn is_secret(kind: &Kind) -> bool {
    kind.group.is_empty()
        && kind.version == "v1"
        && kind.namespaced
        && kind.kind == "Secret"
        && kind.plural == "secrets"
}

pub(crate) fn secret_summary(object: &Value) -> KResult<Value> {
    let meta = &object["metadata"];
    let mut metadata = json!({});
    for field in ["name", "namespace", "uid", "resourceVersion"] {
        metadata[field] = meta[field]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid)?
            .into();
    }
    if !meta["creationTimestamp"].is_null() {
        metadata["creationTimestamp"] = meta["creationTimestamp"]
            .as_str()
            .ok_or_else(invalid)?
            .into();
    }
    let mut keys = match &object["data"] {
        Value::Null => vec![],
        Value::Object(data) => data.keys().collect::<Vec<_>>(),
        _ => return Err(invalid()),
    };
    keys.sort_unstable();
    let mut summary = json!({"apiVersion":"v1","kind":"Secret","metadata":metadata,"keys":keys});
    if !object["type"].is_null() {
        summary["type"] = object["type"].as_str().ok_or_else(invalid)?.into();
    }
    Ok(summary)
}

impl Cluster {
    pub async fn reveal_secret(
        &self,
        object: &ObjectRef,
        resource_version: &str,
        key: &str,
    ) -> KResult<(String, String)> {
        let kind = self.resolve_stream(&object.view)?;
        let namespace = object.namespace.as_deref().ok_or_else(denied)?;
        if object.uid.is_empty()
            || resource_version.is_empty()
            || key.is_empty()
            || (object.view.namespace.is_some() && object.view.namespace != object.namespace)
        {
            return Err(denied());
        }
        let secret = self
            .json(Read::Secret(&kind, namespace, &object.name))
            .await?;
        let meta = &secret["metadata"];
        if secret["apiVersion"] != "v1"
            || secret["kind"] != "Secret"
            || meta["namespace"] != namespace
            || meta["name"] != object.name
            || meta["uid"] != object.uid
            || meta["resourceVersion"] != resource_version
        {
            return Err(failure(404));
        }
        let encoded = secret["data"]
            .get(key)
            .ok_or_else(|| failure(404))?
            .as_str()
            .ok_or_else(invalid)?;
        let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
        match String::from_utf8(bytes) {
            Ok(text) => Ok((text, "utf8".into())),
            Err(_) => Ok((encoded.into(), "base64".into())),
        }
    }
}
