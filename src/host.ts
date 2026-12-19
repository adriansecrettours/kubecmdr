export type Mode = "desktop" | "localWeb" | "hosted";
export type Provider = "kubeconfig" | "google" | "adc";
export type LocalFile = "oauth" | "adc" | "kubeconfig";
export type Endpoint = "dns" | "ip";
export type LoginAttempt = { id: string; url: string };
export type Account = { id: string; label: string; provider: Provider };
export type Selection =
  | { type: "local"; source: string; context: string }
  | {
      type: "google";
      account: string;
      project: string;
      location: string;
      cluster: string;
      endpoint: Endpoint;
    };
export type Cluster = {
  project: string;
  location: string;
  name: string;
  status: string;
  endpoints: Endpoint[];
};
export type Kind = {
  id: string;
  group: string;
  version: string;
  kind: string;
  plural: string;
  namespaced: boolean;
  watchable: boolean;
  section: string;
};
export function isCoreSecret(kind: Kind): boolean {
  return kind.group === "" && kind.version === "v1" && kind.kind === "Secret" &&
    kind.plural === "secrets" && kind.namespaced;
}
export type View = {
  connection: string;
  resource: string;
  namespace: string | null;
  generation: number;
};
export type ObjectRef = { view: View; name: string; namespace: string | null; uid: string };
export type Resource = Record<string, unknown>;
export type ForwardId = string;
export type Scheme = "tcp" | "http" | "https";
export type ForwardStatus = "active" | "reconnecting";
export type Forward = {
  id: ForwardId;
  kind: string;
  namespace: string;
  name: string;
  uid: string;
  remote: number;
  local: number;
  scheme: Scheme;
  status: ForwardStatus;
};
export type ForwardFailure = { id: ForwardId; message: string };
export type EditCommand =
  | { type: "beginYaml"; object: ObjectRef }
  | { type: "reviewYaml"; edit: string; yaml: string }
  | { type: "acceptYamlCurrent"; edit: string; conflictSet: string; index: number }
  | { type: "backToYaml" | "cancelYaml"; edit: string }
  | { type: "applyYaml"; review: string; confirmLocal?: true };
export type FieldDiff = {
  path: string;
  before: string | null;
  after: string | null;
  current: string | null;
  server: boolean;
};
export type EditReply =
  | { type: "yamlDraft"; edit: string; baseline: string; yaml: string }
  | { type: "yamlReview"; review: string; localOnly?: boolean; rows: FieldDiff[] }
  | { type: "yamlConflict"; conflictSet: string; rows: FieldDiff[] }
  | { type: "yamlResult"; object: Resource; yaml: string; written: boolean; adjusted: boolean }
  | { type: "yamlCleared" };
export type VolumeOffer = {
  offer: string;
  cluster: string;
  namespace: string;
  claim: string;
  claimUid: string;
  pv: string;
  pvUid: string;
  mode: string;
  consumers: string[];
  image: string;
  canExtend: boolean;
  hosted: boolean;
  temporaryClaim: boolean;
};
export type Cleanup = { type: "released" } | { type: "pending"; namespace: string; name: string };
export type VolumeStatus = {
  phase: "starting" | "scheduling" | "mounting" | "ready" | "ending" | "ended";
  remaining: number;
  reason: string | null;
  cleanup: Cleanup | null;
};
export type Command =
  | { type: "inspectVolume"; object: ObjectRef }
  | { type: "inspectReleasedVolume"; object: ObjectRef; namespace: string }
  | { type: "createVolumePriority"; object: ObjectRef }
  | { type: "startVolume"; offer: string; trusted: boolean; confirmRebind?: boolean }
  | { type: "claimVolume"; ticket: string }
  | { type: "ackVolume"; handle: string }
  | { type: "extendVolume"; handle: string }
  | { type: "endVolume"; handle: string }
  | EditCommand
  | { type: "startForward"; object: ObjectRef; remote: number; local: number | null; scheme: Scheme }
  | { type: "listForwards"; connection: string }
  | { type: "stopForward"; connection: string; id: ForwardId }
  | { type: "oidcInfo"; source: string; context: string }
  | { type: "oidcSet"; source: string; expected: number; share: boolean }
  | { type: "oidcBegin"; snapshot: string; source: string; context: string }
  | { type: "oidcRetrySave"; source: string; context: string }
  | { type: "oidcStatus"; attempt: string }
  | { type: "oidcCancel"; attempt: string }
  | { type: "capabilities" | "sources" | "localChoices" | "signInStart" | "logout" }
  | { type: "activateAdc"; source: string }
  | { type: "saveConnection"; selection: Selection; label: string | null }
  | { type: "editConnection"; selection: Selection; label: string; context?: string }
  | { type: "removeConnection"; selection: Selection }
  | { type: "signInCancel" | "signInStatus"; attempt: string }
  | { type: "projects" | "forget"; account: string }
  | { type: "clusters"; account: string; project: string }
  | { type: "connect"; selection: Selection }
  | { type: "fileAccess"; connection: string; enable: boolean }
  | { type: "disconnect" | "kinds"; connection: string }
  | { type: "checkDeploymentScale" | "checkDeploymentDelete" | "readDeploymentScale" | "deleteDeployment"; object: ObjectRef }
  | { type: "scaleDeployment"; object: ObjectRef; replicas: number; resourceVersion: string }
  | { type: "checkDeploymentRestart" | "restartDeployment"; object: ObjectRef }
  | { type: "checkStatefulSetScale" | "checkStatefulSetDelete" | "readStatefulSetScale" | "deleteStatefulSet"; object: ObjectRef }
  | { type: "scaleStatefulSet"; object: ObjectRef; replicas: number; resourceVersion: string }
  | { type: "checkStatefulSetRestart" | "restartStatefulSet"; object: ObjectRef }
  | { type: "revealSecret"; object: ObjectRef; resourceVersion: string; key: string }
  | { type: "details" | "events"; object: ObjectRef }
  | { type: "shellInput"; connection: string; shell: string; data: string }
  | { type: "shellResize"; connection: string; shell: string; cols: number; rows: number }
  | { type: "shellClose"; connection: string; shell: string };
export type Reply =
  | { type: "volumeOffer"; offer: VolumeOffer }
  | { type: "volumeStarted"; ticket: string }
  | { type: "volumeClaimed"; handle: string }
  | { type: "volumeAcknowledged" }
  | { type: "volumeExtended"; remaining: number }
  | { type: "volumeEnded"; cleanup: Cleanup }
  | EditReply
  | { type: "capabilities"; mode: Mode; providers: Provider[]; yamlEdits: boolean; portForwarding: boolean }
  | { type: "forwardStarted"; forward: Forward }
  | { type: "forwards"; items: Forward[]; failures: ForwardFailure[] }
  | {
      type: "oidcInfo";
      snapshot: string | null;
      revoked: boolean;
      eligible: boolean;
      share: boolean;
      revision: number;
      reason: string | null;
      issuer: string | null;
      state: "none" | "ready" | "login" | "reconnect" | "unsaved" | "noRefresh";
    }
  | { type: "oidcDone" }
  | { type: "oidcStarted"; attempt: string }
  | { type: "oidcProgress"; complete: boolean }
  | {
      type: "sources";
      sources: { id: string; label: string; contexts: { name: string; namespace: string }[] }[];
      accounts: Account[];
    }
  | {
      type: "localChoices";
      adc: { id: string; label: string };
      saved: { label: string; selection: Selection }[];
    }
  | { type: "adcActivated"; account: Account }
  | { type: "signInStart"; attempt: LoginAttempt }
  | { type: "signInStatus"; account: Account | null }
  | { type: "projects"; projects: { id: string; name: string }[] }
  | { type: "clusters"; page: { clusters: Cluster[]; unreachable: string[] } }
  | { type: "connected"; connection: string; namespace: string; oidc?: boolean }
  | { type: "fileAccess"; allowed: boolean; enabled: boolean }
  | { type: "kinds"; kinds: Kind[]; routeDiscoveryIncomplete?: boolean }
  | { type: "deploymentRestartAccess"; allowed: boolean }
  | { type: "deploymentRestarted" }
  | { type: "deploymentScaleAccess"; allowed: boolean }
  | { type: "deploymentDeleteAccess"; allowed: boolean }
  | { type: "deploymentScale"; replicas: number; resourceVersion: string }
  | { type: "deploymentScaled" }
  | { type: "deploymentDeleted" }
  | { type: "statefulSetRestartAccess"; allowed: boolean }
  | { type: "statefulSetRestarted" }
  | { type: "statefulSetScaleAccess"; allowed: boolean }
  | { type: "statefulSetDeleteAccess"; allowed: boolean }
  | { type: "statefulSetScale"; replicas: number; resourceVersion: string }
  | { type: "statefulSetScaled" }
  | { type: "statefulSetDeleted" }
  | { type: "secretValue"; value: string; encoding: "utf8" | "base64" }
  | { type: "details"; yaml: string; object: Resource }
  | { type: "events"; events: Resource[] }
  | { type: "shellAck" }
  | { type: "saved" | "removed" | "signInCancelled" | "disconnected" | "forgotten" | "loggedOut" };
export type ResultOf<T extends Reply["type"]> = Extract<Reply, { type: T }>;
export type FileAction = "list" | "preview" | "usage";
export type FileKind = "directory" | "regular" | "link" | "special";
export type FileEntry = { name: string; kind: FileKind; bytes: number; modified: number };
export type FileResult =
  | { type: "listing"; entries: FileEntry[]; partial: boolean }
  | { type: "text"; text: string; truncated: boolean }
  | { type: "binary" }
  | { type: "usage"; kib: number };
export type WorkloadStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "pending"
  | "error"
  | "notReady"
  | "ready"
  | "suspended"
  | "scheduled"
  | "terminating"
  | "unknown";

export type Allocation = {
  requested: number | null;
  limit: number | null;
  missingLimits: number;
  invalidLimit: boolean;
};

export type WorkloadChart = {
  kind: string;
  resource: string | null;
  counts: Partial<Record<WorkloadStatus, number>>;
  error: string | null;
};

export type WorkloadSnapshot = {
  type: "workloads";
  charts: WorkloadChart[];
  allocations: Record<string, { cpu: Allocation; memory: Allocation }> | null;
};

export type FluxNode = {
  resource: string;
  row: Row;
  revision: string | null;
  reason: string | null;
  expandable: boolean;
};
export type FluxEdge = { from: string; to: string; relation: "source" | "inventory" | "owner" };
export type FluxIssue = { parent: string | null; label: string; reason: string };
export type FluxSnapshot = { nodes: FluxNode[]; edges: FluxEdge[]; issues: FluxIssue[] };
export type GraphScope = "applied" | "descendant" | "external";
export type GraphNode = { node: FluxNode; scope: GraphScope; scaledDown?: boolean };
export type GraphRelation = "owner" | "routesTo" | "selects" | "reads";
export type GraphEdge = { from: string; to: string; relation: GraphRelation; subset?: string };
export type FluxGraphSnapshot = {
  root: FluxNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  issues: FluxIssue[];
  truncated: boolean;
};
export type FluxView = Pick<View, "connection" | "generation">;

export type RouteParent = {
  kind:string; namespace:string; name:string; section:string; port:number|null;
  status:string; evidence:string[]; listeners:{host:string;description:string}[]; listenersPartial:boolean; gatewayKnown:boolean;
};
export type RouteMatch = {path:string; mode:string; method:string; conditions:string[]};
export type RouteRule = {
  hosts:string[]; matches:RouteMatch[]; filters:string[];
  backends:{serviceName:string|null; label:string; namespace:string; weight:number|null; filters:string[]}[];
};
export type RouteSource = {resource:string; kind:string; row:Row; parents:RouteParent[]; addresses:string[]; rules:RouteRule[]};
export type RouteSnapshot = {
  sources:RouteSource[]; matchLimit:number; truncated:boolean;
  issues:{kind:string; namespace:string|null; reason:string}[];
};
export type Subscription =
  | { type: "volumeStatus"; handle: string }
  | { type: "volumeRead"; handle: string; path: string; action: "list" | "preview" }
  | { type: "podFiles"; object: ObjectRef; container: string; path: string; action: FileAction }
  | { type:"routes"; view: Pick<View,"connection"|"generation">; namespaces:string[] }
  | { type: "fluxGraph"; object: ObjectRef }
  | { type: "flux"; view: FluxView; parent: ObjectRef | null }
  | { type: "workloads"; view: Pick<View, "connection" | "generation"> }
  | { type: "clusterHistory"; view: Pick<View, "connection" | "generation"> }
  | { type: "podHistory"; object: ObjectRef }
  | { type: "podUsage"; view: View }
  | { type: "podMetrics"; object: ObjectRef }
  | { type: "clusterInfo"; view: Pick<View, "connection" | "generation"> }
  | { type: "view"; view: View }
  | { type: "namespaces"; view: View; namespaces: string[] }
  | { type: "podLogs"; object: ObjectRef; container: string; follow: boolean; previous?: boolean }
  | { type: "podShell"; object: ObjectRef; container: string };
export type Change = { generation: number; resourceVersion: string } & (
  | { type: "snapshot"; objects: Resource[] }
  | { type: "upsert"; object: Resource }
  | { type: "delete"; namespace: string | null; name: string; uid: string }
);
export type NodeSummary = {
  name: string;
  ready: boolean | null;
  allocatableCpu: number | null;
  allocatableMemory: number | null;
  cpu: number | null;
  memory: number | null;
  timestamp: string | null;
};
export type ClusterSnapshot = {
  type: "clusterInfo";
  nodes: NodeSummary[];
  nodesError: string | null;
  metricsError: string | null;
};
export type PodUsageSample = {
  namespace: string;
  name: string;
  uid: string | null;
  timestamp: string;
  containers: PodSnapshot["containers"];
};
export type PodSnapshot = {
  type: "podMetrics";
  partial: boolean;
  timestamp: string | null;
  containers: { name: string; cpu: number | null; memory: number | null }[];
};
export type MetricHistory = {
  type: "metricHistory";
  end: number;
  partial: boolean;
  points: { timestamp: number; ready: number | null; cpu: number | null; memory: number | null }[];
};
export type Frame = {
  generation: number;
  subscription: string;
  sequence: number;
  payload:
    | { type: "volumeStatus"; status: VolumeStatus }
    | { type: "volumeRead"; result: FileResult }
    | { type: "podFiles"; result: FileResult }
    | { type:"routes"; snapshot:RouteSnapshot }
    | { type: "fluxGraph"; snapshot: FluxGraphSnapshot }
    | { type: "flux"; snapshot: FluxSnapshot }
    | MetricHistory
    | { type: "podUsage"; samples: PodUsageSample[] }
    | PodSnapshot
    | ClusterSnapshot
    | WorkloadSnapshot
    | { type: "change"; change: Change }
    | { type: "log"; chunk: string }
    | { type: "shellReady" }
    | { type: "shellOutput"; data: string }
    | { type: "shellExit"; code: number | null }
    | { type: "status"; message: string }
    | { type: "end" };
};
export type Sort =
  | "name"
  | "namespace"
  | "claimNamespace"
  | "claimName"
  | "age"
  | "ready"
  | "status"
  | "restarts";
export type ContainerIndicator = {
  name: string;
  role: "app" | "init" | "ephemeral";
  state: "ready" | "unready" | "waiting" | "failed" | "completed" | "unknown";
  reason: string | null;
  restarts: number | null;
  running: boolean;
};
export type PortEntry = {
  nodePort?: number;
  port: number;
  protocol: string;
  label: string;
  target: string | null;
};
export type PodFields = {
  portEntries: PortEntry[];
  ports: string[];
  controlledBy: string | null;
  containers: ContainerIndicator[];
};
export type Cell = { label: string; value: string };
export type SecretSummary = { resourceVersion: string; keys: string[] };
export type Configuration = { cells: Cell[]; secret?: SecretSummary };
export type Row = Omit<ObjectRef, "view"> & {
  service?: { clusterIp: string; externalIp: string; ports: string; portEntries: PortEntry[] };
  configuration?: Configuration;
  node?: {
    ipAddress: string | null;
    kubeVersion: string | null;
    schedulable: boolean;
    readiness: string;
    warnings: string[];
  };
  pod?: PodFields;
  claimNamespace?: string;
  claimName?: string;
  createdAt: string | null;
  ageSeconds: number | null;
  ready: string | null;
  status: string;
  listStatus?: { label: string; conditionStatus?: string };
  restarts: number | null;
};
export type State = {
  generation: number | null;
  resourceVersion: string | null;
  objects: Record<string, Resource>;
};
export type ModelInput = {
  state: State;
  change: Change | null;
  query: {
    namespace: string | null;
    search: string;
    workloadStatus?: WorkloadStatus;
    sort: Sort;
    descending: boolean;
    now: string;
  };
};
export type ModelResult = { state: State; rows: Row[] };
export type VolumeInfo = Pick<
  VolumeOffer,
  "cluster" | "namespace" | "claim" | "canExtend" | "temporaryClaim"
>;
export interface VolumeLauncher {
  deliver(ticket: string, info?: VolumeInfo): Promise<void>;
  close(): void;
  focus(): void;
  readonly closed: AbortSignal;
  readonly cleanup: Promise<Cleanup | undefined>;
}
export type LayoutValues = {
  open?: boolean | null;
  sidebar?: number | null;
  overlay?: number | null;
  details?: number | null;
};
export interface LayoutStore {
  values: LayoutValues;
  save(change: LayoutValues): void;
}
export interface Host {
  layout?: LayoutStore;
  openVolumeWindow?(): Promise<VolumeLauncher>;
  volumeInfo?: VolumeInfo;
  volumeClosed?: AbortSignal;
  session?: { signal: AbortSignal; mode: "hosted" | "localWeb" };
  call(cmd: Command): Promise<Reply>;
  subscribe(request: Subscription, signal: AbortSignal): AsyncIterable<Frame>;
  evaluate(input: ModelInput): Promise<ModelResult>;
  openForward?(connection: string, forward: Forward): Promise<void>;
  /** Only open an authorization request issued by this host. */
  openSignIn?(attempt: LoginAttempt): Promise<void>;
  oauthStatus?(): Promise<[custom: boolean, valid: boolean, bundled: boolean]>;
  resetOAuthClient?(): Promise<void>;
  pickFile?(file: LocalFile): Promise<void>;
  onCloseRequest?(prevent: () => boolean): Promise<() => void>;
  closeWindow?(): Promise<void>;
}
