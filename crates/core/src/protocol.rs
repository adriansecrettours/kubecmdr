use crate::KResult;
use kubecmdr_model::{Change, Query, Resource, Row, State, WorkloadStatus};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

macro_rules! ids {
    ($($name:ident),*) => {$(
        #[derive(Debug, Clone, Copy, Hash, Eq, PartialEq, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(Uuid);

        impl $name {
            pub fn new() -> Self { Self(Uuid::new_v4()) }
        }
        impl Default for $name {
            fn default() -> Self { Self::new() }
        }
        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                self.0.fmt(f)
            }
        }
    )*}
}
ids!(
    ForwardId,
    ConnectionId,
    SubscriptionId,
    ResourceId,
    SourceId,
    AttemptId,
    AccountId,
    EditId,
    ReviewId
);

/// Random bearer capabilities are held in memory and never logged.
pub fn volume_capability() -> String {
    Uuid::new_v4().to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VolumeOffer {
    pub offer: Redacted<String>,
    pub cluster: String,
    pub namespace: String,
    pub claim: String,
    pub claim_uid: String,
    pub pv: String,
    pub pv_uid: String,
    pub mode: String,
    pub consumers: Vec<String>,
    pub image: String,
    pub can_extend: bool,
    pub hosted: bool,
    pub temporary_claim: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, tag = "type")]
pub enum Cleanup {
    Released,
    Pending { namespace: String, name: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VolumeStatus {
    pub phase: String,
    pub remaining: u64,
    pub reason: Option<String>,
    pub cleanup: Option<Cleanup>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VolumeAction {
    List,
    Preview,
}

/// Wire-compatible data that must not appear in debug output.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Redacted<T>(T);

impl<T> From<T> for Redacted<T> {
    fn from(value: T) -> Self {
        Self(value)
    }
}

impl<T> AsRef<T> for Redacted<T> {
    fn as_ref(&self) -> &T {
        &self.0
    }
}

impl Redacted<String> {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl<T> std::fmt::Debug for Redacted<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[redacted]")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FieldDiff {
    pub path: Redacted<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub before: Option<Redacted<String>>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub after: Option<Redacted<String>>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub current: Option<Redacted<String>>,
    pub server: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum OidcState {
    None,
    Ready,
    Login,
    Reconnect,
    Unsaved,
    NoRefresh,
}

#[derive(Debug, Clone, Serialize, Deserialize, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Desktop,
    LocalWeb,
    Hosted,
}
#[derive(Debug, Clone, Serialize, Deserialize, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Kubeconfig,
    Adc,
    Google,
}
#[derive(Debug, Clone, Serialize, Deserialize, Copy, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Endpoint {
    Dns,
    Ip,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "type",
    deny_unknown_fields
)]
pub enum Selection {
    Local {
        source: SourceId,
        context: String,
    },
    Google {
        account: AccountId,
        project: String,
        location: String,
        cluster: String,
        endpoint: Endpoint,
    },
}
/// Base64 terminal bytes that serialize as a string and stay out of diagnostics.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ShellData(String);

impl From<String> for ShellData {
    fn from(data: String) -> Self {
        Self(data)
    }
}

impl AsRef<[u8]> for ShellData {
    fn as_ref(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

impl std::fmt::Debug for ShellData {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[redacted]")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "type",
    deny_unknown_fields
)]
pub enum Command {
    CreateVolumePriority {
        object: ObjectRef,
    },
    InspectReleasedVolume {
        object: ObjectRef,
        namespace: String,
    },
    InspectVolume {
        object: ObjectRef,
    },
    StartVolume {
        offer: Redacted<String>,
        trusted: bool,
        #[serde(default)]
        confirm_rebind: bool,
    },
    ClaimVolume {
        ticket: Redacted<String>,
    },
    AckVolume {
        handle: Redacted<String>,
    },
    ExtendVolume {
        handle: Redacted<String>,
    },
    EndVolume {
        handle: Redacted<String>,
    },
    OidcInfo {
        source: SourceId,
        context: String,
    },
    OidcSet {
        source: SourceId,
        expected: u64,
        share: bool,
    },
    OidcBegin {
        snapshot: String,
        source: SourceId,
        context: String,
    },
    OidcStatus {
        attempt: AttemptId,
    },
    OidcCancel {
        attempt: AttemptId,
    },
    OidcRetrySave {
        source: SourceId,
        context: String,
    },
    Capabilities,
    StartForward {
        object: ObjectRef,
        remote: u16,
        local: Option<u16>,
        scheme: Scheme,
    },
    ListForwards {
        connection: ConnectionId,
    },
    StopForward {
        connection: ConnectionId,
        id: ForwardId,
    },
    Sources,
    LocalChoices,
    ActivateAdc {
        source: SourceId,
    },
    SaveConnection {
        selection: Selection,
        label: Option<String>,
    },
    EditConnection {
        selection: Selection,
        label: String,
        context: Option<String>,
    },
    RemoveConnection {
        selection: Selection,
    },
    SignInCancel {
        attempt: AttemptId,
    },
    SignInStart,
    SignInStatus {
        attempt: AttemptId,
    },
    Projects {
        account: AccountId,
    },
    Clusters {
        account: AccountId,
        project: String,
    },
    Connect {
        selection: Selection,
    },
    Kinds {
        connection: ConnectionId,
    },
    CheckDeploymentScale {
        object: ObjectRef,
    },
    CheckDeploymentDelete {
        object: ObjectRef,
    },
    ReadDeploymentScale {
        object: ObjectRef,
    },
    ScaleDeployment {
        object: ObjectRef,
        replicas: i32,
        resource_version: String,
    },
    DeleteDeployment {
        object: ObjectRef,
    },
    CheckDeploymentRestart {
        object: ObjectRef,
    },
    RestartDeployment {
        object: ObjectRef,
    },
    CheckStatefulSetScale {
        object: ObjectRef,
    },
    CheckStatefulSetDelete {
        object: ObjectRef,
    },
    ReadStatefulSetScale {
        object: ObjectRef,
    },
    ScaleStatefulSet {
        object: ObjectRef,
        replicas: i32,
        resource_version: String,
    },
    DeleteStatefulSet {
        object: ObjectRef,
    },
    CheckStatefulSetRestart {
        object: ObjectRef,
    },
    RestartStatefulSet {
        object: ObjectRef,
    },
    RevealSecret {
        object: ObjectRef,
        resource_version: String,
        key: String,
    },
    Details {
        object: ObjectRef,
    },
    Events {
        object: ObjectRef,
    },
    FileAccess {
        connection: ConnectionId,
        enable: bool,
    },
    ShellInput {
        connection: ConnectionId,
        shell: SubscriptionId,
        data: ShellData,
    },
    ShellResize {
        connection: ConnectionId,
        shell: SubscriptionId,
        cols: u16,
        rows: u16,
    },
    ShellClose {
        connection: ConnectionId,
        shell: SubscriptionId,
    },
    Disconnect {
        connection: ConnectionId,
    },
    Forget {
        account: AccountId,
    },
    BeginYaml {
        object: ObjectRef,
    },
    ReviewYaml {
        edit: EditId,
        yaml: Redacted<String>,
    },
    AcceptYamlCurrent {
        edit: EditId,
        conflict_set: ReviewId,
        index: usize,
    },
    BackToYaml {
        edit: EditId,
    },
    CancelYaml {
        edit: EditId,
    },
    ApplyYaml {
        review: ReviewId,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        confirm_local: bool,
    },
    Logout,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "type",
    deny_unknown_fields
)]
pub enum Reply {
    VolumeOffer {
        offer: VolumeOffer,
    },
    VolumeStarted {
        ticket: Redacted<String>,
    },
    VolumeClaimed {
        handle: Redacted<String>,
    },
    VolumeAcknowledged,
    VolumeExtended {
        remaining: u64,
    },
    VolumeEnded {
        cleanup: Cleanup,
    },
    ForwardStarted {
        forward: Forward,
    },
    Forwards {
        items: Vec<Forward>,
        failures: Vec<ForwardFailure>,
    },
    OidcInfo {
        snapshot: Option<String>,
        revoked: bool,
        eligible: bool,
        share: bool,
        revision: u64,
        reason: Option<String>,
        issuer: Option<String>,
        state: OidcState,
    },
    OidcStarted {
        attempt: AttemptId,
    },
    OidcProgress {
        complete: bool,
    },
    OidcDone,
    Capabilities {
        port_forwarding: bool,
        mode: Mode,
        providers: Vec<ProviderKind>,
        yaml_edits: bool,
    },
    Sources {
        sources: Vec<Source>,
        accounts: Vec<AccountRef>,
    },
    LocalChoices {
        adc: AdcChoice,
        saved: Vec<SavedConnection>,
    },
    AdcActivated {
        account: AccountRef,
    },
    Saved,
    Removed,
    SignInCancelled,
    SignInStart {
        attempt: LoginAttempt,
    },
    SignInStatus {
        account: Option<AccountRef>,
    },
    Projects {
        projects: Vec<Project>,
    },
    Clusters {
        page: ClusterPage,
    },
    Connected {
        connection: ConnectionId,
        namespace: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        oidc: Option<bool>,
    },
    Kinds {
        kinds: Vec<Kind>,
        route_discovery_incomplete: bool,
    },
    DeploymentRestartAccess {
        allowed: bool,
    },
    DeploymentRestarted,
    DeploymentScaleAccess {
        allowed: bool,
    },
    DeploymentDeleteAccess {
        allowed: bool,
    },
    DeploymentScale {
        replicas: i32,
        resource_version: String,
    },
    DeploymentScaled,
    DeploymentDeleted,
    StatefulSetRestartAccess {
        allowed: bool,
    },
    StatefulSetRestarted,
    StatefulSetScaleAccess {
        allowed: bool,
    },
    StatefulSetDeleteAccess {
        allowed: bool,
    },
    StatefulSetScale {
        replicas: i32,
        resource_version: String,
    },
    StatefulSetScaled,
    StatefulSetDeleted,
    SecretValue {
        value: Redacted<String>,
        encoding: String,
    },
    Details {
        yaml: String,
        object: Resource,
    },
    Events {
        events: Vec<Resource>,
    },
    FileAccess {
        allowed: bool,
        enabled: bool,
    },
    Disconnected,
    Forgotten,
    YamlDraft {
        edit: EditId,
        baseline: Redacted<String>,
        yaml: Redacted<String>,
    },
    YamlReview {
        review: ReviewId,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        local_only: bool,
        rows: Vec<FieldDiff>,
    },
    YamlConflict {
        conflict_set: ReviewId,
        rows: Vec<FieldDiff>,
    },
    YamlResult {
        object: Redacted<Resource>,
        yaml: Redacted<String>,
        written: bool,
        adjusted: bool,
    },
    YamlCleared {},
    ShellAck,
    LoggedOut,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scheme {
    Tcp,
    Http,
    Https,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ForwardStatus {
    Active,
    Reconnecting,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Forward {
    pub id: ForwardId,
    pub kind: String,
    pub namespace: String,
    pub name: String,
    pub uid: String,
    pub remote: u16,
    pub local: u16,
    pub scheme: Scheme,
    pub status: ForwardStatus,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ForwardFailure {
    pub id: ForwardId,
    pub message: String,
}

// Keep reply payloads out of diagnostics, including future sensitive variants.
impl std::fmt::Debug for Reply {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::VolumeOffer { .. } => "VolumeOffer",
            Self::VolumeStarted { .. } => "VolumeStarted",
            Self::VolumeClaimed { .. } => "VolumeClaimed",
            Self::VolumeAcknowledged => "VolumeAcknowledged",
            Self::VolumeExtended { .. } => "VolumeExtended",
            Self::VolumeEnded { .. } => "VolumeEnded",
            Self::ForwardStarted { .. } => "ForwardStarted",
            Self::Forwards { .. } => "Forwards",
            Self::OidcInfo { .. } => "OidcInfo",
            Self::OidcStarted { .. } => "OidcStarted",
            Self::OidcProgress { .. } => "OidcProgress",
            Self::OidcDone => "OidcDone",
            Self::Capabilities { .. } => "Capabilities",
            Self::Sources { .. } => "Sources",
            Self::LocalChoices { .. } => "LocalChoices",
            Self::AdcActivated { .. } => "AdcActivated",
            Self::Saved => "Saved",
            Self::Removed => "Removed",
            Self::SignInCancelled => "SignInCancelled",
            Self::SignInStart { .. } => "SignInStart",
            Self::SignInStatus { .. } => "SignInStatus",
            Self::Projects { .. } => "Projects",
            Self::Clusters { .. } => "Clusters",
            Self::Connected { .. } => "Connected",
            Self::Kinds { .. } => "Kinds",
            Self::DeploymentRestartAccess { .. } => "DeploymentRestartAccess",
            Self::DeploymentRestarted => "DeploymentRestarted",
            Self::DeploymentScaleAccess { .. } => "DeploymentScaleAccess",
            Self::DeploymentDeleteAccess { .. } => "DeploymentDeleteAccess",
            Self::DeploymentScale { .. } => "DeploymentScale",
            Self::DeploymentScaled => "DeploymentScaled",
            Self::DeploymentDeleted => "DeploymentDeleted",
            Self::StatefulSetRestartAccess { .. } => "StatefulSetRestartAccess",
            Self::StatefulSetRestarted => "StatefulSetRestarted",
            Self::StatefulSetScaleAccess { .. } => "StatefulSetScaleAccess",
            Self::StatefulSetDeleteAccess { .. } => "StatefulSetDeleteAccess",
            Self::StatefulSetScale { .. } => "StatefulSetScale",
            Self::StatefulSetScaled => "StatefulSetScaled",
            Self::StatefulSetDeleted => "StatefulSetDeleted",
            Self::SecretValue { .. } => "SecretValue",
            Self::Details { .. } => "Details",
            Self::Events { .. } => "Events",
            Self::FileAccess { .. } => "FileAccess",
            Self::Disconnected => "Disconnected",
            Self::Forgotten => "Forgotten",
            Self::YamlDraft { .. } => "YamlDraft",
            Self::YamlReview { .. } => "YamlReview",
            Self::YamlConflict { .. } => "YamlConflict",
            Self::YamlResult { .. } => "YamlResult",
            Self::YamlCleared { .. } => "YamlCleared",
            Self::ShellAck => "ShellAck",
            Self::LoggedOut => "LoggedOut",
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "type",
    deny_unknown_fields
)]
pub enum Subscription {
    VolumeStatus {
        handle: Redacted<String>,
    },
    VolumeRead {
        handle: Redacted<String>,
        path: Redacted<String>,
        action: VolumeAction,
    },
    Routes {
        view: ClusterView,
        namespaces: Vec<String>,
    },
    ClusterHistory {
        view: ClusterView,
    },
    PodHistory {
        object: ObjectRef,
    },
    FluxGraph {
        object: ObjectRef,
    },
    Flux {
        view: ClusterView,
        parent: Option<ObjectRef>,
    },
    Workloads {
        view: ClusterView,
    },
    ClusterInfo {
        view: ClusterView,
    },
    View {
        view: View,
    },
    Namespaces {
        view: View,
        namespaces: Vec<String>,
    },
    PodFiles {
        object: ObjectRef,
        container: String,
        path: String,
        action: FileAction,
    },
    PodLogs {
        object: ObjectRef,
        container: String,
        follow: bool,
        #[serde(default)]
        previous: bool,
    },
    PodShell {
        object: ObjectRef,
        container: String,
    },
    PodUsage {
        view: View,
    },
    PodMetrics {
        object: ObjectRef,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "type",
    deny_unknown_fields
)]
pub enum Payload {
    VolumeStatus {
        status: VolumeStatus,
    },
    VolumeRead {
        result: Redacted<FileResult>,
    },
    PodFiles {
        result: FileResult,
    },
    Routes {
        snapshot: RouteSnapshot,
    },
    MetricHistory {
        end: i64,
        points: Vec<HistoryPoint>,
        partial: bool,
    },
    PodUsage {
        samples: Vec<PodUsageSample>,
    },
    PodMetrics {
        timestamp: Option<String>,
        containers: Vec<ContainerUsage>,
        partial: bool,
    },
    FluxGraph {
        snapshot: FluxGraphSnapshot,
    },
    Flux {
        snapshot: FluxSnapshot,
    },
    Workloads {
        charts: Vec<WorkloadChart>,
        allocations: Option<BTreeMap<String, NodeAllocation>>,
    },
    ClusterInfo {
        nodes: Vec<NodeSummary>,
        nodes_error: Option<String>,
        metrics_error: Option<String>,
    },
    Change {
        change: Change,
    },
    Log {
        chunk: String,
    },
    Status {
        message: String,
    },
    ShellReady,
    ShellOutput {
        data: ShellData,
    },
    ShellExit {
        code: Option<i32>,
    },
    End,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClusterView {
    pub connection: ConnectionId,
    pub generation: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FluxSnapshot {
    pub nodes: Vec<FluxNode>,
    pub edges: Vec<FluxEdge>,
    pub issues: Vec<FluxIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FluxGraphSnapshot {
    pub root: FluxNode,
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub issues: Vec<FluxIssue>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GraphNode {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub scaled_down: bool,
    pub node: FluxNode,
    pub scope: GraphScope,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GraphScope {
    Applied,
    Descendant,
    External,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    pub relation: GraphRelation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GraphRelation {
    Owner,
    RoutesTo,
    Selects,
    Reads,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FluxNode {
    pub resource: ResourceId,
    pub row: Row,
    pub revision: Option<String>,
    pub reason: Option<String>,
    pub expandable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FluxEdge {
    pub from: String,
    pub to: String,
    pub relation: FluxRelation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FluxRelation {
    Source,
    Inventory,
    Owner,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FluxIssue {
    pub parent: Option<String>,
    pub label: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkloadChart {
    pub kind: String,
    pub resource: Option<ResourceId>,
    pub counts: BTreeMap<WorkloadStatus, u32>,
    pub error: Option<String>,
}

/// Minute bucket end in UTC milliseconds, CPU cores, used GiB and count of ready nodes.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryPoint {
    pub timestamp: i64,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
    pub ready: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NodeAllocation {
    pub cpu: Allocation,
    pub memory: Allocation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Allocation {
    pub requested: Option<f64>,
    pub limit: Option<f64>,
    pub missing_limits: u32,
    pub invalid_limit: bool,
}

impl Default for Allocation {
    fn default() -> Self {
        Self {
            requested: Some(0.0),
            limit: None,
            missing_limits: 0,
            invalid_limit: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PodUsageSample {
    pub namespace: String,
    pub name: String,
    pub uid: Option<String>,
    pub timestamp: String,
    pub containers: Vec<ContainerUsage>,
}

/// CPU in cores and memory in GiB. Unknown quantities stay absent.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContainerUsage {
    pub name: String,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
}

/// CPU in cores and memory in GiB. Unknown quantities stay absent.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NodeSummary {
    pub name: String,
    pub ready: Option<bool>,
    pub allocatable_cpu: Option<f64>,
    pub allocatable_memory: Option<f64>,
    pub cpu: Option<f64>,
    pub memory: Option<f64>,
    pub timestamp: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountRef {
    pub id: AccountId,
    pub label: String,
    pub provider: ProviderKind,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginAttempt {
    pub id: AttemptId,
    pub url: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdcChoice {
    pub id: SourceId,
    pub label: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedConnection {
    pub label: String,
    pub selection: Selection,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub id: SourceId,
    pub label: String,
    pub contexts: Vec<Context>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Context {
    pub name: String,
    pub namespace: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Project {
    pub id: String,
    pub name: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClusterInfo {
    pub project: String,
    pub location: String,
    pub name: String,
    pub status: String,
    pub endpoints: Vec<Endpoint>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClusterPage {
    pub clusters: Vec<ClusterInfo>,
    pub unreachable: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Kind {
    pub id: ResourceId,
    pub group: String,
    pub version: String,
    pub kind: String,
    pub plural: String,
    pub namespaced: bool,
    pub watchable: bool,
    pub section: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct View {
    pub connection: ConnectionId,
    pub resource: ResourceId,
    pub namespace: Option<String>,
    pub generation: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObjectRef {
    pub view: View,
    pub name: String,
    pub namespace: Option<String>,
    pub uid: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Frame {
    pub generation: u64,
    pub subscription: SubscriptionId,
    pub sequence: u64,
    pub payload: Payload,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelInput {
    pub state: State,
    pub change: Option<Change>,
    pub query: Query,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelOutput {
    pub state: State,
    pub rows: Vec<Row>,
}

pub fn project(mut input: ModelInput) -> ModelOutput {
    if let Some(change) = input.change {
        kubecmdr_model::reduce(&mut input.state, change);
    }
    let rows = kubecmdr_model::rows(&input.state, &input.query);
    ModelOutput {
        state: input.state,
        rows,
    }
}

/// A producer should also observe the supplied cancellation token during network I/O.
pub struct Feed {
    receiver: mpsc::Receiver<KResult<Frame>>,
    cancel: CancellationToken,
}
impl Feed {
    pub fn channel(cancel: CancellationToken) -> (mpsc::Sender<KResult<Frame>>, Self) {
        let (sender, receiver) = mpsc::channel(32);
        (sender, Self { receiver, cancel })
    }
    pub async fn recv(&mut self) -> Option<KResult<Frame>> {
        tokio::select! {
            biased;
            _ = self.cancel.cancelled() => {
                self.receiver.close();
                None
            },
            result = self.receiver.recv() => result
        }
    }
}
impl Drop for Feed {
    fn drop(&mut self) {
        self.cancel.cancel()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileAction {
    List,
    Preview,
    Usage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileKind {
    Directory,
    Regular,
    Link,
    Special,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub kind: FileKind,
    pub bytes: u64,
    /// Seconds since the Unix epoch.
    pub modified: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum FileResult {
    Listing {
        entries: Vec<FileEntry>,
        partial: bool,
    },
    Text {
        text: String,
        truncated: bool,
    },
    Binary,
    Usage {
        kib: u64,
    },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSnapshot {
    pub sources: Vec<kubecmdr_model::routes::RouteSource>,
    pub issues: Vec<RouteIssue>,
    pub match_limit: usize,
    pub truncated: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RouteIssue {
    pub kind: String,
    pub namespace: Option<String>,
    pub reason: String,
}
