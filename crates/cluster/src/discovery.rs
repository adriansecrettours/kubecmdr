use crate::{
    client::invalid,
    policy::{collection, denied, Read},
    Cluster,
};
use futures_util::{stream, StreamExt};
use kubecmdr_core::{KResult, Kind, ResourceId, View};

impl Cluster {
    pub async fn kinds(&self) -> KResult<Vec<Kind>> {
        self.catalog
            .get_or_try_init(|| self.discover())
            .await
            .cloned()
    }

    pub(crate) fn resolve(&self, view: &View) -> KResult<Kind> {
        let kind = self
            .catalog
            .get()
            .and_then(|kinds| kinds.iter().find(|k| k.id == view.resource))
            .ok_or_else(denied)?;
        collection(kind, view.namespace.as_deref())?;
        Ok(kind.clone())
    }

    async fn discover(&self) -> KResult<Vec<Kind>> {
        let core = self.resources("", "v1").await;
        let groups = self.json(Read::Groups).await;
        let mut kinds = match core {
            Ok(kinds) => kinds,
            Err(err) if groups.is_err() => return Err(err),
            Err(_) => vec![],
        };
        let groups = match groups {
            Ok(value) => value,
            Err(_) if !kinds.is_empty() => return Ok(kinds),
            Err(err) => return Err(err),
        };
        let preferred = groups["groups"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|group| {
                Some((
                    group["name"].as_str()?.to_owned(),
                    group["preferredVersion"]["version"].as_str()?.to_owned(),
                ))
            })
            .collect::<Vec<_>>();
        let mut results = stream::iter(preferred)
            .map(|(group, version)| async move { self.resources(&group, &version).await })
            .buffered(6);
        while let Some(result) = results.next().await {
            if let Ok(mut extra) = result {
                kinds.append(&mut extra);
            }
        }
        if kinds.is_empty() {
            return Err(invalid());
        }
        Ok(kinds)
    }

    async fn resources(&self, group: &str, version: &str) -> KResult<Vec<Kind>> {
        let data = self.json(Read::Resources(group, version)).await?;
        let resources = data["resources"].as_array().ok_or_else(invalid)?;
        Ok(resources
            .iter()
            .filter_map(|resource| {
                let verbs = resource["verbs"].as_array()?;
                if !verbs.iter().any(|v| v == "list") {
                    return None;
                }
                let kind = Kind {
                    id: ResourceId::new(),
                    group: group.into(),
                    version: version.into(),
                    kind: resource["kind"].as_str()?.to_owned(),
                    plural: resource["name"].as_str()?.to_owned(),
                    namespaced: resource["namespaced"].as_bool()?,
                    section: "generic".into(),
                    watchable: verbs.iter().any(|v| v == "watch"),
                };
                collection(&kind, None).ok()?;
                Some(kind)
            })
            .collect())
    }
}
