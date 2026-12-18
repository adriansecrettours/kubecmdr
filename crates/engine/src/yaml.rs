use super::*;
use kubecmdr_cluster::edit::{Conflicts, Edit, Outcome, Review, RowDiff};
use tokio::time::{Duration, Instant};

const REVIEW_LIFETIME: Duration = Duration::from_secs(300);
const MAX_DRAFT_BYTES: usize = 1024 * 1024;

pub(super) struct Slot {
    connection: ConnectionId,
    id: EditId,
    edit: Option<Arc<Edit>>,
    confirmation: Option<Confirmation>,
    pending: Option<Arc<Pending>>,
}

enum Confirmation {
    Review {
        id: ReviewId,
        issued: Instant,
        review: Review,
    },
    Conflicts {
        id: ReviewId,
        conflicts: Conflicts,
    },
}

struct Pending {
    cancel: CancellationToken,
    applying: bool,
}

/// The pending allocation identifies a single operation generation. Dropping
/// the caller's future releases only its own reservation.
struct Operation<'a> {
    owner: &'a Owner,
    connection: ConnectionId,
    pending: Arc<Pending>,
}

impl Slot {
    fn ensure_idle(&self) -> KResult<()> {
        if self
            .pending
            .as_ref()
            .is_some_and(|pending| pending.applying)
        {
            return Err(edit_error("staleState", "An apply is already in progress."));
        }
        Ok(())
    }

    fn invalidate(&mut self) {
        self.confirmation = None;
        if let Some(pending) = self.pending.take() {
            pending.cancel.cancel();
        }
    }

    fn reserve<'a>(
        &mut self,
        owner: &'a Owner,
        cancel: CancellationToken,
        applying: bool,
    ) -> Operation<'a> {
        self.invalidate();
        let pending = Arc::new(Pending { cancel, applying });
        self.pending = Some(pending.clone());
        Operation {
            owner,
            connection: self.connection,
            pending,
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.invalidate();
    }
}

impl Operation<'_> {
    fn matches(&self, slot: &Slot) -> bool {
        slot.connection == self.connection
            && slot
                .pending
                .as_ref()
                .is_some_and(|pending| Arc::ptr_eq(pending, &self.pending))
    }

    fn finish<T>(
        self,
        result: KResult<T>,
        update: impl FnOnce(&mut Option<Slot>, T) -> Reply,
    ) -> KResult<Reply> {
        let mut state = self.owner.state.lock().unwrap();
        if self.pending.cancel.is_cancelled()
            || !state.edit.as_ref().is_some_and(|slot| self.matches(slot))
        {
            // The cluster classifies interruptions after persistent dispatch.
            // A surviving owner needs that result even after changing connections.
            if let Err(error) = result {
                if error.code == "outcomeUnknown" {
                    return Err(error);
                }
            }
            return Err(stale());
        }
        let value = result.map_err(|mut error| {
            error.retryable = false;
            error
        })?;
        let reply = update(&mut state.edit, value);
        if let Some(slot) = &mut state.edit {
            slot.pending = None;
        }
        Ok(reply)
    }
}

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.pending.cancel.cancel();
        let mut state = self.owner.state.lock().unwrap();
        if let Some(slot) = state.edit.as_mut().filter(|slot| self.matches(slot)) {
            if slot.edit.is_some() {
                slot.pending = None;
            } else {
                state.edit = None;
            }
        }
    }
}

fn edit_error(code: &str, message: &str) -> AppError {
    AppError::new(code, "edit_yaml", message, false)
}

fn stale() -> AppError {
    edit_error(
        "staleState",
        "This edit or review is obsolete. Review the current draft again.",
    )
}

fn draft(id: EditId, edit: &Edit) -> Reply {
    Reply::YamlDraft {
        edit: id,
        baseline: edit.baseline().to_owned().into(),
        yaml: edit.yaml().to_owned().into(),
    }
}

fn rows(rows: &[RowDiff]) -> Vec<FieldDiff> {
    rows.iter()
        .map(|row| FieldDiff {
            path: row.path.clone().into(),
            before: row.before.clone().map(Into::into),
            after: row.after.clone().map(Into::into),
            current: row.current.clone().map(Into::into),
            server: row.server,
        })
        .collect()
}

fn finish_outcome(operation: Operation<'_>, outcome: KResult<Outcome>) -> KResult<Reply> {
    let prepared = outcome.map(|outcome| match outcome {
        Outcome::Ready(review) => {
            let id = ReviewId::new();
            let reply = Reply::YamlReview {
                review: id,
                local_only: review.local_only(),
                rows: rows(review.rows()),
            };
            let confirmation = Confirmation::Review {
                id,
                issued: Instant::now(),
                review,
            };
            (Some(confirmation), reply)
        }
        Outcome::Blocked(conflicts) => {
            let id = ReviewId::new();
            let reply = Reply::YamlConflict {
                conflict_set: id,
                rows: rows(conflicts.rows()),
            };
            (Some(Confirmation::Conflicts { id, conflicts }), reply)
        }
        Outcome::Finished {
            object,
            written,
            adjusted,
        } => {
            // Keep the full server-returned object available to the viewer.
            // JSON also preserves its values as a YAML 1.2 document if encoding fails.
            let yaml = serde_yaml_ng::to_string(&object).unwrap_or_else(|_| object.to_string());
            (
                None,
                Reply::YamlResult {
                    object: object.into(),
                    yaml: yaml.into(),
                    written,
                    adjusted,
                },
            )
        }
    });
    operation.finish(prepared, |slot, (confirmation, reply)| {
        if let Some(confirmation) = confirmation {
            slot.as_mut().unwrap().confirmation = Some(confirmation);
        } else {
            *slot = None;
        }
        reply
    })
}

impl Engine {
    pub(super) async fn yaml(&self, id: SessionId, owner: &Owner, cmd: Command) -> KResult<Reply> {
        if !owner.yaml_edits {
            return Err(edit_error(
                "editUnavailable",
                "YAML editing is unavailable in this session.",
            ));
        }
        match cmd {
            Command::BeginYaml { object } => self.begin_yaml(id, owner, object).await,
            Command::ReviewYaml { edit, yaml } => {
                self.review_yaml(id, owner, edit, yaml.as_str()).await
            }
            Command::ApplyYaml {
                review,
                confirm_local,
            } => self.apply_yaml(id, owner, review, confirm_local).await,
            Command::AcceptYamlCurrent {
                edit,
                conflict_set,
                index,
            } => {
                let mut state = owner.state.lock().unwrap();
                let slot = Self::editable_slot(&mut state, edit)?;
                let Some(Confirmation::Conflicts { conflicts, .. }) = slot
                    .confirmation
                    .take_if(|confirmation| matches!(confirmation, Confirmation::Conflicts { id, .. } if *id == conflict_set))
                else {
                    return Err(stale());
                };
                let updated = slot
                    .edit
                    .as_ref()
                    .unwrap()
                    .accept_current(&conflicts, index)?;
                // A caller missing this reply still holds the old draft and must
                // never review it against the newly reconciled baseline.
                slot.id = EditId::new();
                let reply = draft(slot.id, &updated);
                slot.edit = Some(Arc::new(updated));
                Ok(reply)
            }
            Command::BackToYaml { edit } | Command::CancelYaml { edit } => {
                let mut state = owner.state.lock().unwrap();
                let slot = Self::editable_slot(&mut state, edit)?;
                if matches!(cmd, Command::CancelYaml { .. }) {
                    state.edit = None;
                } else {
                    slot.invalidate();
                }
                Ok(Reply::YamlCleared {})
            }
            _ => unreachable!(),
        }
    }

    fn editable_slot(state: &mut State, id: EditId) -> KResult<&mut Slot> {
        let slot = state
            .edit
            .as_mut()
            .filter(|slot| slot.id == id && slot.edit.is_some())
            .ok_or_else(|| edit_error("editExpired", "This edit is no longer active."))?;
        slot.ensure_idle()?;
        Ok(slot)
    }

    async fn begin_yaml(&self, id: SessionId, owner: &Owner, object: ObjectRef) -> KResult<Reply> {
        let connection = object.view.connection;
        let edit = EditId::new();
        let (cluster, operation) = {
            let mut state = owner.state.lock().unwrap();
            let target = self.sessions.get(id, connection)?;
            let cluster = state.active.clone().ok_or_else(obsolete)?;
            if let Some(previous) = &state.edit {
                previous.ensure_idle()?;
            }
            let mut slot = Slot {
                connection,
                id: edit,
                edit: None,
                confirmation: None,
                pending: None,
            };
            let operation = slot.reserve(owner, target.child_token(), false);
            state.edit = Some(slot);
            (cluster, operation)
        };
        let result = tokio::select! {
            biased;
            _ = operation.pending.cancel.cancelled() => Err(stale()),
            result = cluster.begin_yaml(&object) => result,
        };
        operation.finish(result, |slot, result| {
            let reply = draft(edit, &result);
            slot.as_mut().unwrap().edit = Some(Arc::new(result));
            reply
        })
    }

    async fn review_yaml(
        &self,
        id: SessionId,
        owner: &Owner,
        edit: EditId,
        yaml: &str,
    ) -> KResult<Reply> {
        let (cluster, baseline, operation) = {
            let mut state = owner.state.lock().unwrap();
            let cluster = state.active.clone().ok_or_else(obsolete)?;
            let slot = Self::editable_slot(&mut state, edit)?;
            let target = self.sessions.get(id, slot.connection)?;
            let operation = slot.reserve(owner, target.child_token(), false);
            (cluster, slot.edit.as_ref().unwrap().clone(), operation)
        };
        if yaml.len() > MAX_DRAFT_BYTES {
            return Err(edit_error(
                "invalid_yaml",
                "The YAML draft exceeds the 1 MiB editing limit.",
            ));
        }
        let outcome = tokio::select! {
            biased;
            _ = operation.pending.cancel.cancelled() => Err(stale()),
            result = cluster.review_yaml(&baseline, yaml) => result,
        };
        finish_outcome(operation, outcome)
    }

    async fn apply_yaml(
        &self,
        id: SessionId,
        owner: &Owner,
        review: ReviewId,
        confirm_local: bool,
    ) -> KResult<Reply> {
        let (cluster, edit, confirmation, operation) = {
            let mut state = owner.state.lock().unwrap();
            let cluster = state.active.clone().ok_or_else(obsolete)?;
            let slot = state.edit.as_mut().ok_or_else(stale)?;
            slot.ensure_idle()?;
            let Some(Confirmation::Review { issued, review, .. }) = slot
                .confirmation
                .take_if(|confirmation| matches!(confirmation, Confirmation::Review { id, .. } if *id == review))
            else {
                return Err(stale());
            };
            if issued.elapsed() >= REVIEW_LIFETIME || review.local_only() != confirm_local {
                return Err(stale());
            }
            let target = self.sessions.get(id, slot.connection)?;
            let operation = slot.reserve(owner, target.child_token(), true);
            (
                cluster,
                slot.edit.as_ref().unwrap().clone(),
                review,
                operation,
            )
        };
        // Apply delegates target cancellation to the cluster so that an
        // interrupted persistent request can report an unknown outcome.
        if operation.pending.cancel.is_cancelled() {
            return Err(stale());
        }
        let outcome = cluster.apply_yaml(&edit, confirmation).await;
        finish_outcome(operation, outcome)
    }
}
