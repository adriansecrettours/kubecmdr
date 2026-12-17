use crate::{AppError, ConnectionId, KResult, Target};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

// Host-issued only. Commands cannot deserialize this type.
#[derive(Debug, Clone, Copy, Hash, Eq, PartialEq)]
pub struct SessionId(Uuid);
impl SessionId {
    pub fn new() -> Self {
        Self(Uuid::new_v4())
    }
}
impl Default for SessionId {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Default)]
pub struct Sessions(Mutex<HashMap<SessionId, (ConnectionId, Arc<Target>)>>);

fn denied() -> AppError {
    AppError::new(
        "invalidConnection",
        "connection",
        "Connection unavailable.",
        false,
    )
}

impl Sessions {
    pub fn open(&self, owner: SessionId, target: Target) -> ConnectionId {
        let id = ConnectionId::new();
        let old = self.0.lock().unwrap().insert(owner, (id, Arc::new(target)));
        if let Some((_, target)) = old {
            target.cancel.cancel()
        }
        id
    }
    pub fn get(&self, owner: SessionId, id: ConnectionId) -> KResult<Arc<Target>> {
        self.0
            .lock()
            .unwrap()
            .get(&owner)
            .filter(|(current, target)| *current == id && !target.cancel.is_cancelled())
            .map(|(_, target)| target.clone())
            .ok_or_else(denied)
    }
    pub fn close(&self, owner: SessionId, id: ConnectionId) -> KResult<()> {
        let target = {
            let mut connections = self.0.lock().unwrap();
            if !connections
                .get(&owner)
                .is_some_and(|(current, _)| *current == id)
            {
                return Err(denied());
            }
            connections.remove(&owner).unwrap().1
        };
        target.cancel.cancel();
        Ok(())
    }
    pub fn close_owner(&self, owner: SessionId) {
        let old = self.0.lock().unwrap().remove(&owner);
        if let Some((_, target)) = old {
            target.cancel.cancel()
        }
    }
}
impl Drop for Sessions {
    fn drop(&mut self) {
        for (_, target) in self.0.get_mut().unwrap().values() {
            target.cancel.cancel()
        }
    }
}
