use super::*;

impl Engine {
    pub async fn call(&self, id: SessionId, cmd: Command) -> KResult<Reply> {
        let owner = self.owner(id)?;
        if matches!(cmd, Command::Logout) {
            self.expire(id);
            return Ok(Reply::LoggedOut);
        }
        tokio::select! {
            biased;
            _ = owner.life.cancelled() => Err(expired()),
            result = self.dispatch(id, &owner, cmd) => result,
        }
    }
    async fn dispatch(&self, id: SessionId, owner: &Owner, cmd: Command) -> KResult<Reply> {
        let r = &owner.registry;
        let google = || r.provider(ProviderKind::Google);
        Ok(match cmd {
            Command::InspectVolume { object } => {
                return self.inspect_volume(id, owner, object, false, None).await
            }
            Command::CreateVolumePriority { object } => {
                return self.inspect_volume(id, owner, object, true, None).await
            }
            Command::InspectReleasedVolume { object, namespace } => {
                return self
                    .inspect_volume(id, owner, object, false, Some(&namespace))
                    .await
            }
            Command::StartVolume {
                offer,
                trusted,
                confirm_rebind,
            } => return self.confirm_volume(id, owner, offer.as_str(), trusted, confirm_rebind),
            Command::ClaimVolume { ticket } => {
                return self.claim_volume(id, owner, ticket.as_str())
            }
            Command::AckVolume { handle } => return self.ack_volume(id, owner, handle.as_str()),
            Command::ExtendVolume { handle } => {
                return self.extend_volume(id, owner, handle.as_str()).await
            }
            Command::EndVolume { handle } => {
                return self.end_volume(id, owner, handle.as_str()).await
            }
            Command::Capabilities => Reply::Capabilities {
                port_forwarding: forwards::supported(r.mode()),
                mode: r.mode(),
                providers: r.providers(),
                yaml_edits: owner.yaml_edits,
            },
            Command::StartForward { .. }
            | Command::ListForwards { .. }
            | Command::StopForward { .. } => return self.forward_command(id, owner, cmd).await,
            Command::Sources => {
                let mut sources = vec![];
                let mut accounts = vec![];
                for kind in r.providers() {
                    let p = r.provider(kind)?;
                    sources.extend(p.sources().await?);
                    accounts.extend(
                        p.accounts()
                            .await?
                            .into_iter()
                            .filter(|a| a.provider == kind),
                    );
                }
                let state = owner.state.lock().unwrap();
                accounts.retain(|a| {
                    !state
                        .accounts
                        .get(&a.id)
                        .is_some_and(CancellationToken::is_cancelled)
                });
                Reply::Sources { sources, accounts }
            }
            Command::LocalChoices => {
                let (adc, saved) = r.provider(ProviderKind::Adc)?.local_choices()?;
                Reply::LocalChoices { adc, saved }
            }
            Command::SaveConnection { selection, label } => {
                if owner.state.lock().unwrap().connected.as_ref() != Some(&selection) {
                    return Err(obsolete());
                }
                r.provider(ProviderKind::Adc)?
                    .save_connection(&selection, label)?;
                Reply::Saved
            }
            Command::EditConnection {
                selection,
                label,
                context,
            } => {
                r.provider(ProviderKind::Adc)?
                    .edit_connection(&selection, label, context)?;
                Reply::Saved
            }
            Command::RemoveConnection { selection } => {
                r.provider(ProviderKind::Adc)?
                    .remove_connection(&selection)?;
                Reply::Removed
            }
            Command::ActivateAdc { source } => Reply::AdcActivated {
                account: r.provider(ProviderKind::Adc)?.activate_adc(source).await?,
            },
            Command::SignInCancel { attempt } => {
                google()?.cancel(attempt).await?;
                Reply::SignInCancelled
            }
            Command::SignInStart => Reply::SignInStart {
                attempt: google()?.begin().await?,
            },
            Command::SignInStatus { attempt } => Reply::SignInStatus {
                account: google()?.status(attempt).await?,
            },
            Command::Projects { account }
            | Command::Clusters { account, .. }
            | Command::Forget { account } => {
                let provider = r.account(account).await?;
                let cancel = owner
                    .state
                    .lock()
                    .unwrap()
                    .accounts
                    .entry(account)
                    .or_default()
                    .clone();
                let run = async {
                    Ok(match cmd {
                        Command::Clusters { project, .. } => Reply::Clusters {
                            page: provider.clusters(account, &project).await?,
                        },
                        Command::Projects { .. } => Reply::Projects {
                            projects: provider.projects(account).await?,
                        },
                        _ => {
                            let result = provider.forget(account).await;
                            self.revoke(id, r.mode(), account, result.is_ok());
                            result?;
                            Reply::Forgotten
                        }
                    })
                };
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Err(obsolete()),
                    result = run => result?,
                }
            }
            Command::Connect { selection } => return self.connect(id, owner, selection).await,
            Command::FileAccess { connection, enable } => {
                let mut state = owner.state.lock().unwrap();
                self.sessions.get(id, connection)?;
                if enable && owner.files_allowed {
                    state.files_enabled = Some(connection);
                }
                Reply::FileAccess {
                    allowed: owner.files_allowed,
                    enabled: state.files_enabled == Some(connection),
                }
            }
            Command::ShellInput { .. }
            | Command::ShellResize { .. }
            | Command::ShellClose { .. } => {
                return self.shell_control(id, cmd);
            }
            Command::Disconnect { connection } => {
                let mut state = owner.state.lock().unwrap();
                self.sessions.get(id, connection)?;
                self.clear(id, &mut state);
                Reply::Disconnected
            }
            Command::Kinds { connection } => {
                let (cluster, _) = self.cluster(id, owner, connection)?;
                let mut kinds = cluster.kinds().await?;
                for kind in &mut kinds {
                    kind.section = r.view(&kind.group, &kind.kind).into();
                }
                Reply::Kinds {
                    kinds,
                    route_discovery_incomplete: cluster.route_discovery_incomplete(),
                }
            }
            Command::CheckDeploymentScale { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let allowed = cluster.deployment(&object)?.check_scale().await?;
                Reply::DeploymentScaleAccess { allowed }
            }
            Command::CheckDeploymentDelete { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let allowed = cluster.deployment(&object)?.check_delete().await?;
                Reply::DeploymentDeleteAccess { allowed }
            }
            Command::ReadDeploymentScale { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let (replicas, resource_version) =
                    cluster.deployment(&object)?.read_scale().await?;
                Reply::DeploymentScale {
                    replicas,
                    resource_version,
                }
            }
            Command::ScaleDeployment {
                object,
                replicas,
                resource_version,
            } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                cluster
                    .deployment(&object)?
                    .scale(replicas, &resource_version)
                    .await?;
                Reply::DeploymentScaled
            }
            Command::DeleteDeployment { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                cluster.deployment(&object)?.delete().await?;
                Reply::DeploymentDeleted
            }
            Command::CheckDeploymentRestart { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let allowed = cluster.deployment(&object)?.check_restart().await?;
                Reply::DeploymentRestartAccess { allowed }
            }
            Command::RestartDeployment { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                cluster.deployment(&object)?.restart().await?;
                Reply::DeploymentRestarted
            }
            Command::CheckStatefulSetScale { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let allowed = cluster.stateful_set(&object)?.check_scale().await?;
                Reply::StatefulSetScaleAccess { allowed }
            }
            Command::CheckStatefulSetDelete { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let allowed = cluster.stateful_set(&object)?.check_delete().await?;
                Reply::StatefulSetDeleteAccess { allowed }
            }
            Command::ReadStatefulSetScale { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let (replicas, resource_version) =
                    cluster.stateful_set(&object)?.read_scale().await?;
                Reply::StatefulSetScale {
                    replicas,
                    resource_version,
                }
            }
            Command::ScaleStatefulSet {
                object,
                replicas,
                resource_version,
            } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                cluster
                    .stateful_set(&object)?
                    .scale(replicas, &resource_version)
                    .await?;
                Reply::StatefulSetScaled
            }
            Command::DeleteStatefulSet { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                cluster.stateful_set(&object)?.delete().await?;
                Reply::StatefulSetDeleted
            }
            Command::CheckStatefulSetRestart { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let allowed = cluster.stateful_set(&object)?.check_restart().await?;
                Reply::StatefulSetRestartAccess { allowed }
            }
            Command::RestartStatefulSet { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                cluster.stateful_set(&object)?.restart().await?;
                Reply::StatefulSetRestarted
            }
            Command::RevealSecret {
                object,
                resource_version,
                key,
            } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let (value, encoding) = cluster
                    .reveal_secret(&object, &resource_version, &key)
                    .await?;
                Reply::SecretValue {
                    value: value.into(),
                    encoding,
                }
            }
            Command::Details { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                let (yaml, object) = cluster.details(&object).await?;
                Reply::Details { yaml, object }
            }
            Command::Events { object } => {
                let (cluster, _) = self.cluster(id, owner, object.view.connection)?;
                Reply::Events {
                    events: cluster.events(&object).await?,
                }
            }
            Command::BeginYaml { .. }
            | Command::ReviewYaml { .. }
            | Command::AcceptYamlCurrent { .. }
            | Command::BackToYaml { .. }
            | Command::CancelYaml { .. }
            | Command::ApplyYaml { .. } => return self.yaml(id, owner, cmd).await,
            Command::Logout => unreachable!(),
        })
    }

    async fn connect(&self, id: SessionId, owner: &Owner, selection: Selection) -> KResult<Reply> {
        // Supersede even a resolution still awaiting credentials. Never hold a lock across I/O.
        let current = {
            let mut state = owner.state.lock().unwrap();
            self.clear(id, &mut state);
            if let Selection::Google { account, .. } = selection {
                if state
                    .accounts
                    .get(&account)
                    .is_some_and(CancellationToken::is_cancelled)
                {
                    return Err(obsolete());
                }
                state.account = Some(account);
            }
            state.selection = owner.life.child_token();
            state.selection.clone()
        };
        let target = tokio::select! {
            biased;
            _ = current.cancelled() => return Err(obsolete()),
            result = owner.registry.resolve(&selection) => result?,
        };
        let mut state = owner.state.lock().unwrap();
        if current.is_cancelled() {
            return Err(obsolete());
        }
        let namespace = target.namespace.clone();
        let connection = self.sessions.open(id, target);
        match Cluster::new(self.sessions.get(id, connection)?) {
            Ok(cluster) => state.active = Some(cluster),
            Err(e) => {
                self.clear(id, &mut state);
                return Err(e);
            }
        }
        state.connected = Some(selection);
        Ok(Reply::Connected {
            connection,
            namespace,
        })
    }
}
