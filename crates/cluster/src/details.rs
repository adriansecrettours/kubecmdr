use crate::{
    client::{failure, invalid},
    policy::{denied, Read},
    Cluster,
};
use kubecmdr_core::{KResult, Kind, ObjectRef};
use serde_json::Value;

impl Cluster {
    pub(crate) fn selected(&self, object: &ObjectRef) -> KResult<Kind> {
        let kind = self.resolve(&object.view)?;
        if object.uid.is_empty()
            || (object.view.namespace.is_some() && object.view.namespace != object.namespace)
        {
            return Err(denied());
        }
        Read::Object(&kind, object.namespace.as_deref(), &object.name).path()?;
        Ok(kind)
    }
    pub(crate) async fn get(&self, kind: &Kind, object: &ObjectRef) -> KResult<Value> {
        let value = self
            .json(Read::Object(
                kind,
                object.namespace.as_deref(),
                &object.name,
            ))
            .await?;
        let meta = &value["metadata"];
        if meta["uid"] != object.uid
            || meta["name"] != object.name
            || meta["namespace"].as_str() != object.namespace.as_deref()
        {
            return Err(failure(404));
        }
        Ok(value)
    }
    pub async fn details(&self, object: &ObjectRef) -> KResult<(String, Value)> {
        let value = self.get(&self.selected(object)?, object).await?;
        let yaml = serde_yaml_ng::to_string(&value).map_err(|_| invalid())?;
        Ok((yaml, value))
    }
    pub async fn events(&self, object: &ObjectRef) -> KResult<Vec<Value>> {
        self.selected(object)?;
        let mut page = self
            .json(Read::Events(object.namespace.as_deref(), &object.uid))
            .await?;
        let mut events = std::mem::take(page["items"].as_array_mut().ok_or_else(invalid)?);
        events.retain(|e| e["involvedObject"]["uid"] == object.uid);
        Ok(events)
    }
}
