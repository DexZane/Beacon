import type {
  AlertEvent,
  AlertMetric,
  AlertOperator,
  AlertRule,
  APIToken,
  ApiResponse,
  AuditLogItem,
  AuditLogPage,
  AuditLogQuery,
  BackhaulOverviewResponse,
  BackupSnapshotItem,
  BatchOpsResponse,
  BootstrapPayload,
  ChannelConfig,
  ChannelKind,
  CreateAPITokenResult,
  EventHook,
  HookDelivery,
  IncidentItem,
  LatestReleaseInfo,
  MetricPoint,
  NodeItem,
  NodeMetricsSummary,
  NodePatch,
  NodeUptimeSummary,
  NotificationChannel,
  PasskeyItem,
  ProbeIPFamily,
  ProbeKind,
  ProbeMatrixItem,
  ProbeSeries,
  ProbeTask,
  RemoteBackupConfig,
  SelectorRule,
  SetupRequest,
  SetupResult,
  SiteSettings,
  ThemeInfo,
  TimelineItem,
  TrafficLimitType,
  WsStreamMessage,
} from "../types/contract";

type StepUpHandler = (reason?: string) => Promise<boolean>;

let registeredStepUpHandler: StepUpHandler | null = null;
let inflightStepUpPromise: Promise<boolean> | null = null;
let cachedCsrfToken: string | null = null;
let inflightCsrfPromise: Promise<string | null> | null = null;

const CSRF_HEADER_NAME = "X-Beacon-CSRF-Token";
const CSRF_EXEMPT_PATHS = new Set([
  "/api/v1/setup",
  "/api/v1/auth/login",
  "/api/v1/auth/passkeys/login/begin",
  "/api/v1/auth/passkeys/login/finish",
]);

function isMutatingMethod(method?: string): boolean {
  const m = (method ?? "GET").toUpperCase();
  return m === "POST" || m === "PATCH" || m === "PUT" || m === "DELETE";
}

function setCachedCsrfToken(token?: string | null): void {
  const trimmed = token?.trim() ?? "";
  cachedCsrfToken = trimmed ? trimmed : null;
}

export async function fetchCsrfToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedCsrfToken) {
    return cachedCsrfToken;
  }
  if (!inflightCsrfPromise) {
    inflightCsrfPromise = (async () => {
      try {
        const res = await fetch("/api/v1/auth/csrf", {
          credentials: "include",
          cache: "no-store",
          headers: {
            "X-Beacon-Request": "1",
          },
        });
        if (!res.ok) {
          return null;
        }
        const payload = (await res.json()) as ApiResponse<{ csrf_token?: string }>;
        const tok = payload?.ok ? payload.data?.csrf_token?.trim() ?? "" : "";
        if (tok) {
          cachedCsrfToken = tok;
          return tok;
        }
        return null;
      } catch {
        return null;
      }
    })().finally(() => {
      inflightCsrfPromise = null;
    });
  }
  return inflightCsrfPromise;
}

export function registerStepUpHandler(handler: StepUpHandler | null): void {
  registeredStepUpHandler = handler;
}

async function requestStepUpVerification(reason?: string): Promise<boolean> {
  if (!registeredStepUpHandler) return false;
  if (!inflightStepUpPromise) {
    inflightStepUpPromise = registeredStepUpHandler(reason).finally(() => {
      inflightStepUpPromise = null;
    });
  }
  return inflightStepUpPromise;
}

async function apiFetch<T>(
  path: string,
  init?: RequestInit,
  allowStepUpRetry = true,
  allowCsrfRetry = true,
): Promise<T> {
  const { headers: initHeaders, ...restInit } = init ?? {};
  const needsCsrf = isMutatingMethod(restInit.method) && !CSRF_EXEMPT_PATHS.has(path);
  const csrfToken = needsCsrf ? await fetchCsrfToken() : null;

  const headers = new Headers({
    "Content-Type": "application/json",
    "X-Beacon-Request": "1",
  });
  if (initHeaders) {
    new Headers(initHeaders).forEach((value, key) => {
      headers.set(key, value);
    });
  }
  if (csrfToken) {
    headers.set(CSRF_HEADER_NAME, csrfToken);
  }

  const res = await fetch(path, {
    credentials: "include",
    ...restInit,
    headers,
  });

  let payload: ApiResponse<T> | null = null;
  try {
    payload = (await res.json()) as ApiResponse<T>;
  } catch {
    // non-json response
  }

  if (
    allowCsrfRetry &&
    needsCsrf &&
    res.status === 403 &&
    payload?.error?.code === "CSRF_TOKEN_REQUIRED"
  ) {
    setCachedCsrfToken(null);
    const refreshed = await fetchCsrfToken(true);
    if (refreshed) {
      return apiFetch<T>(path, init, allowStepUpRetry, false);
    }
  }

  if (
    allowStepUpRetry &&
    res.status === 403 &&
    payload?.error?.code === "STEP_UP_REQUIRED" &&
    path !== "/api/v1/auth/step-up"
  ) {
    const verified = await requestStepUpVerification(payload.error.message);
    if (verified) {
      return apiFetch<T>(path, init, false, allowCsrfRetry);
    }
  }

  if (!res.ok || !payload || !payload.ok) {
    const msg = payload?.error?.message || `请求失败 (${res.status})`;
    throw new Error(msg);
  }
  return payload.data as T;
}

export function fetchStepUpStatus(): Promise<{
  required: boolean;
  verified: boolean;
  expires_at?: number;
  passkey_enabled?: boolean;
}> {
  return apiFetch("/api/v1/auth/step-up");
}

export function verifyStepUp(
  password: string,
  totpCode?: string,
): Promise<{ verified: boolean; expires_at: number }> {
  return apiFetch(
    "/api/v1/auth/step-up",
    {
      method: "POST",
      body: JSON.stringify({
        password,
        ...(totpCode ? { totp_code: totpCode } : {}),
      }),
    },
    false,
  );
}

export function beginStepUpPasskey(): Promise<Record<string, unknown>> {
  return apiFetch("/api/v1/auth/step-up/passkey/begin", { method: "POST" }, false);
}

export function finishStepUpPasskey(payload: {
  challenge: string;
  credential_id: string;
  client_data_json: string;
  authenticator_data: string;
  signature: string;
}): Promise<{ verified: boolean; expires_at: number }> {
  return apiFetch(
    "/api/v1/auth/step-up/passkey/finish",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    false,
  );
}

export function createTerminalTicket(nodeId: string): Promise<{
  ticket: string;
  node_id: string;
  expires_at: number;
  expires_in_sec: number;
}> {
  return apiFetch(`/api/v1/nodes/${encodeURIComponent(nodeId)}/terminal/ticket`, {
    method: "POST",
  });
}

export function fetchBootstrap(): Promise<BootstrapPayload> {
  return apiFetch<BootstrapPayload>("/api/v1/bootstrap");
}

export async function setupSystem(req: SetupRequest): Promise<SetupResult> {
  const res = await apiFetch<SetupResult>("/api/v1/setup", {
    method: "POST",
    body: JSON.stringify(req),
  });
  setCachedCsrfToken(res.csrf_token);
  return res;
}

export async function loginAdmin(
  username: string,
  password: string,
  totpCode?: string,
): Promise<{
  username: string;
  authenticated: boolean;
  requires_totp?: boolean;
  csrf_token?: string;
}> {
  const res = await apiFetch<{
    username: string;
    authenticated: boolean;
    requires_totp?: boolean;
    csrf_token?: string;
  }>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({
      username,
      password,
      ...(totpCode ? { totp_code: totpCode } : {}),
    }),
  });
  if (res.authenticated && res.csrf_token) {
    setCachedCsrfToken(res.csrf_token);
  }
  return res;
}

export function fetchTotpStatus(): Promise<{
  enabled: boolean;
  recovery_remaining: number;
}> {
  return apiFetch("/api/v1/auth/totp");
}

export function beginTotpSetup(): Promise<{
  secret: string;
  otpauth_uri: string;
  issuer: string;
  account: string;
}> {
  return apiFetch("/api/v1/auth/totp/setup", { method: "POST" });
}

export function confirmTotpSetup(code: string): Promise<{
  enabled: boolean;
  recovery_codes: string[];
  recovery_remaining: number;
}> {
  return apiFetch("/api/v1/auth/totp/confirm", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function disableTotp(
  password: string,
  code: string,
): Promise<{ enabled: boolean; recovery_remaining: number }> {
  return apiFetch("/api/v1/auth/totp/disable", {
    method: "POST",
    body: JSON.stringify({ password, code }),
  });
}

export interface AdminSessionItem {
  id: string;
  username: string;
  ip: string;
  user_agent: string;
  created_at: number;
  last_seen_at: number;
  expires_at: number;
  current: boolean;
}

export function fetchAdminSessions(): Promise<AdminSessionItem[]> {
  return apiFetch<AdminSessionItem[]>("/api/v1/auth/sessions");
}

export function revokeAdminSession(id: string): Promise<{ revoked: string }> {
  return apiFetch(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchPasskeys(): Promise<PasskeyItem[]> {
  return apiFetch<PasskeyItem[]>("/api/v1/auth/passkeys");
}

export function beginPasskeyRegister(): Promise<Record<string, unknown>> {
  return apiFetch("/api/v1/auth/passkeys/register/begin", { method: "POST" });
}

export function finishPasskeyRegister(payload: {
  challenge: string;
  name: string;
  client_data_json: string;
  attestation_object: string;
  transports?: string[];
}): Promise<PasskeyItem> {
  return apiFetch<PasskeyItem>("/api/v1/auth/passkeys/register/finish", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deletePasskey(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/auth/passkeys/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function beginPasskeyLogin(): Promise<Record<string, unknown>> {
  return apiFetch("/api/v1/auth/passkeys/login/begin", { method: "POST" });
}

export async function finishPasskeyLogin(payload: {
  challenge: string;
  credential_id: string;
  client_data_json: string;
  authenticator_data: string;
  signature: string;
}): Promise<{ username: string; authenticated: boolean; csrf_token?: string }> {
  const res = await apiFetch<{ username: string; authenticated: boolean; csrf_token?: string }>(
    "/api/v1/auth/passkeys/login/finish",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  if (res.authenticated && res.csrf_token) {
    setCachedCsrfToken(res.csrf_token);
  }
  return res;
}

export interface BrandingAssetItem {
  filename: string;
  url: string;
  size: number;
  modified_at: number;
}

export function fetchBrandingAssets(): Promise<BrandingAssetItem[]> {
  return apiFetch<BrandingAssetItem[]>("/api/v1/branding/assets");
}

export function deleteBrandingAsset(filename: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/branding/assets/${encodeURIComponent(filename)}`, {
    method: "DELETE",
  });
}

export async function logoutAdmin(): Promise<{ authenticated: boolean }> {
  try {
    return await apiFetch("/api/v1/auth/logout", { method: "POST" });
  } finally {
    setCachedCsrfToken(null);
  }
}

export function changeAdminPassword(
  oldPassword: string,
  newPassword: string,
): Promise<{ updated: boolean }> {
  return apiFetch("/api/v1/auth/password", {
    method: "POST",
    body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
  });
}

export function fetchNodes(signal?: AbortSignal): Promise<NodeItem[]> {
  return apiFetch<NodeItem[]>("/api/v1/nodes", signal ? { signal } : undefined);
}

export function deleteNode(nodeId: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/nodes/${encodeURIComponent(nodeId)}`, {
    method: "DELETE",
  });
}

export function fetchNodeMetrics(
  nodeId: string,
  fromTS: number,
  toTS: number,
  stepSec?: number,
  signal?: AbortSignal,
): Promise<MetricPoint[]> {
  const stepQuery = stepSec ? `&step=${stepSec}` : "";
  return apiFetch<MetricPoint[]>(
    `/api/v1/nodes/${encodeURIComponent(nodeId)}/metrics?from=${fromTS}&to=${toTS}${stepQuery}`,
    signal ? { signal } : undefined,
  );
}

export function fetchNodesMetricsSummary(
  fromTS: number,
  toTS: number,
  signal?: AbortSignal,
): Promise<Record<string, NodeMetricsSummary>> {
  return apiFetch<Record<string, NodeMetricsSummary>>(
    `/api/v1/nodes/metrics/summary?from=${fromTS}&to=${toTS}`,
    signal ? { signal } : undefined,
  );
}

export function fetchNodeProbes(
  nodeId: string,
  fromTS: number,
  toTS: number,
  signal?: AbortSignal,
): Promise<ProbeSeries[]> {
  return apiFetch<ProbeSeries[]>(
    `/api/v1/nodes/${encodeURIComponent(nodeId)}/probes?from=${fromTS}&to=${toTS}`,
    signal ? { signal } : undefined,
  );
}

export function fetchNodeTimeline(
  nodeId: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<TimelineItem[]> {
  return apiFetch<TimelineItem[]>(
    `/api/v1/nodes/${encodeURIComponent(nodeId)}/timeline?limit=${limit}`,
    signal ? { signal } : undefined,
  );
}

export function patchNode(nodeId: string, patch: NodePatch): Promise<NodeItem> {
  return apiFetch<NodeItem>(`/api/v1/nodes/${encodeURIComponent(nodeId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function putNode(nodeId: string, patch: NodePatch): Promise<NodeItem> {
  return apiFetch<NodeItem>(`/api/v1/nodes/${encodeURIComponent(nodeId)}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export function refreshNodeGeo(nodeId: string): Promise<NodeItem> {
  return apiFetch<NodeItem>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/geo/refresh`, {
    method: "POST",
  });
}

export function upgradeNodeAgent(
  nodeId: string,
  input: { version: string; url: string; sha256?: string; signature?: string },
): Promise<{ node_id: string; version: string; status: string }> {
  return apiFetch(`/api/v1/nodes/${encodeURIComponent(nodeId)}/upgrade`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function fetchNodesUptime(
  days = 30,
  signal?: AbortSignal,
): Promise<Record<string, NodeUptimeSummary>> {
  return apiFetch<Record<string, NodeUptimeSummary>>(
    `/api/v1/nodes/uptime?days=${days}`,
    signal ? { signal } : undefined,
  );
}

export function fetchNodesBackhaul(
  signal?: AbortSignal,
  nodeId?: string,
): Promise<BackhaulOverviewResponse> {
  const trimmedNodeId = nodeId?.trim();
  const path = trimmedNodeId
    ? `/api/v1/nodes/backhaul?node_id=${encodeURIComponent(trimmedNodeId)}`
    : "/api/v1/nodes/backhaul";
  return apiFetch<BackhaulOverviewResponse>(
    path,
    signal ? { signal } : undefined,
  );
}

export function refreshNodesBackhaul(): Promise<{ started: boolean; running: boolean }> {
  return apiFetch<{ started: boolean; running: boolean }>("/api/v1/nodes/backhaul/refresh", {
    method: "POST",
  });
}

export function runNodeDiag(
  nodeId: string,
  req: { kind: string; target: string; timeout_ms?: number },
): Promise<{
  id: string;
  kind: string;
  target: string;
  ok: boolean;
  duration_ms: number;
  output: string;
  cert_days_left?: number | null;
  error?: string;
}> {
  return apiFetch(`/api/v1/nodes/${encodeURIComponent(nodeId)}/diag`, {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export function runNodeOps(
  nodeId: string,
  req: { action: string; target?: string; timeout_sec?: number },
): Promise<{
  id: string;
  action: string;
  target?: string;
  ok: boolean;
  duration_ms: number;
  output: string;
  error?: string;
}> {
  return apiFetch(`/api/v1/nodes/${encodeURIComponent(nodeId)}/ops`, {
    method: "POST",
    body: JSON.stringify(req),
  });
}

export function fetchSystemBackups(): Promise<BackupSnapshotItem[]> {
  return apiFetch<BackupSnapshotItem[]>("/api/v1/system/backups");
}

export function createSystemBackup(): Promise<BackupSnapshotItem> {
  return apiFetch<BackupSnapshotItem>("/api/v1/system/backups", {
    method: "POST",
  });
}

export function restoreSystemBackup(name: string): Promise<{
  status: string;
  restored_from: string;
  safety_backup?: string;
}> {
  return apiFetch(`/api/v1/system/backups/${encodeURIComponent(name)}/restore`, {
    method: "POST",
  });
}

export async function uploadRestoreSystemBackup(
  file: File,
  allowStepUpRetry = true,
  allowCsrfRetry = true,
): Promise<{
  status: string;
  restored_from: string;
  safety_backup?: string;
}> {
  const csrfToken = await fetchCsrfToken();
  const form = new FormData();
  form.append("file", file);
  const headers: Record<string, string> = { "X-Beacon-Request": "1" };
  if (csrfToken) {
    headers[CSRF_HEADER_NAME] = csrfToken;
  }
  const res = await fetch("/api/v1/system/backup/restore", {
    method: "POST",
    credentials: "include",
    headers,
    body: form,
  });
  let payload: ApiResponse<{
    status: string;
    restored_from: string;
    safety_backup?: string;
  }> | null = null;
  try {
    payload = await res.json();
  } catch {
    // ignore
  }
  if (
    allowCsrfRetry &&
    res.status === 403 &&
    payload?.error?.code === "CSRF_TOKEN_REQUIRED"
  ) {
    setCachedCsrfToken(null);
    const refreshed = await fetchCsrfToken(true);
    if (refreshed) {
      return uploadRestoreSystemBackup(file, allowStepUpRetry, false);
    }
  }
  if (
    allowStepUpRetry &&
    res.status === 403 &&
    payload?.error?.code === "STEP_UP_REQUIRED"
  ) {
    const verified = await requestStepUpVerification(payload.error.message);
    if (verified) {
      return uploadRestoreSystemBackup(file, false, allowCsrfRetry);
    }
  }
  if (!res.ok || !payload || !payload.ok || !payload.data) {
    throw new Error(payload?.error?.message || `快照恢复失败 (${res.status})`);
  }
  return payload.data;
}

export function importDeclarativeConfig(payload: unknown): Promise<{
  site_updated?: boolean;
  probes_upserted?: number;
  rules_upserted?: number;
}> {
  return apiFetch("/api/v1/system/declarative", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function migrateNodeData(
  targetId: string,
  input: { source_id: string; delete_source: boolean },
): Promise<{
  source_id: string;
  target_id: string;
  source_name: string;
  target_name: string;
  deleted_source: boolean;
}> {
  return apiFetch(`/api/v1/nodes/${encodeURIComponent(targetId)}/migrate`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function runBatchNodeOps(input: {
  ids?: string[];
  selector?: SelectorRule;
  action: string;
  target?: string;
  timeout_sec?: number;
}): Promise<BatchOpsResponse> {
  return apiFetch<BatchOpsResponse>("/api/v1/nodes/batch-ops", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function sendDigestNow(): Promise<{
  sent: number;
  failed: number;
  summary: string;
}> {
  return apiFetch("/api/v1/system/digest/send", { method: "POST" });
}

export function fetchRemoteBackupConfig(): Promise<RemoteBackupConfig> {
  return apiFetch<RemoteBackupConfig>("/api/v1/system/backups/remote");
}

export function saveRemoteBackupConfig(
  cfg: Partial<RemoteBackupConfig>,
): Promise<RemoteBackupConfig> {
  return apiFetch<RemoteBackupConfig>("/api/v1/system/backups/remote", {
    method: "PUT",
    body: JSON.stringify(cfg),
  });
}

export function testRemoteBackup(): Promise<{ status: string; file: string }> {
  return apiFetch("/api/v1/system/backups/remote/test", {
    method: "POST",
  });
}

export function fetchIncidents(
  limit = 30,
  signal?: AbortSignal,
): Promise<IncidentItem[]> {
  return apiFetch<IncidentItem[]>(
    `/api/v1/incidents?limit=${limit}`,
    signal ? { signal } : undefined,
  );
}

export function createIncident(input: {
  title: string;
  body: string;
  status: IncidentItem["status"];
  severity: IncidentItem["severity"];
}): Promise<IncidentItem> {
  return apiFetch<IncidentItem>("/api/v1/incidents", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateIncident(
  id: string,
  input: Partial<Pick<IncidentItem, "title" | "body" | "status" | "severity">>,
): Promise<IncidentItem> {
  return apiFetch<IncidentItem>(`/api/v1/incidents/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteIncident(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/incidents/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function downloadSystemBackup(): Promise<void> {
  const res = await fetch("/api/v1/system/backup", {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    let msg = `备份下载失败 (${res.status})`;
    try {
      const payload = (await res.json()) as ApiResponse<unknown>;
      if (payload?.error?.message) msg = payload.error.message;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const d = new Date();
  const dateStr = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
    d.getDate(),
  ).padStart(2, "0")}`;
  const a = document.createElement("a");
  a.href = url;
  a.download = `beacon-core-${dateStr}.db`;
  a.click();
  URL.revokeObjectURL(url);
}

export function batchPatchNodes(patch: {
  ids: string[];
  group?: string;
  tags?: string[];
  muted_until?: number;
  traffic_limit?: number;
  traffic_limit_type?: TrafficLimitType;
  traffic_reset_day?: number;
  bandwidth_mbps?: number;
  renew_cycle?: boolean;
}): Promise<{ updated: number }> {
  return apiFetch("/api/v1/nodes/batch", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function fetchLatestRelease(refresh = false): Promise<LatestReleaseInfo> {
  const qs = refresh ? "?refresh=1" : "";
  return apiFetch<LatestReleaseInfo>(`/api/v1/system/latest-release${qs}`);
}

export function upgradeServer(): Promise<{ version: string; status: string }> {
  return apiFetch<{ version: string; status: string }>("/api/v1/system/upgrade", {
    method: "POST",
  });
}

export function fetchInstallScript(
  input: {
    server_url?: string;
    group: string;
    tags: string[];
    docker?: boolean;
    services?: string[];
    thermal?: boolean;
  },
  signal?: AbortSignal,
): Promise<{ command: string; enroll_token: string }> {
  return apiFetch("/api/v1/nodes/install-script", {
    method: "POST",
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  });
}

export function rotateEnrollToken(): Promise<{ enroll_token: string }> {
  return apiFetch("/api/v1/nodes/enroll-token/rotate", {
    method: "POST",
  });
}

export function fetchProbes(): Promise<ProbeTask[]> {
  return apiFetch<ProbeTask[]>("/api/v1/probes");
}

export function createProbe(input: {
  name: string;
  kind: ProbeKind;
  target: string;
  ip_family?: ProbeIPFamily;
  interval_sec?: number;
  timeout_ms?: number;
  selector: SelectorRule;
}): Promise<ProbeTask> {
  return apiFetch<ProbeTask>("/api/v1/probes", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function toggleProbe(
  id: string,
  enabled: boolean,
): Promise<{ id: string; enabled: boolean }> {
  return apiFetch(`/api/v1/probes/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
}

export function updateProbe(
  id: string,
  input: {
    name: string;
    kind: ProbeKind;
    target: string;
    ip_family?: ProbeIPFamily;
    interval_sec: number;
    timeout_ms: number;
    selector: SelectorRule;
    enabled: boolean;
  },
): Promise<ProbeTask> {
  return apiFetch<ProbeTask>(`/api/v1/probes/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function fetchProbeMatrix(
  id: string,
  fromTS: number,
  toTS: number,
  signal?: AbortSignal,
): Promise<ProbeMatrixItem[]> {
  return apiFetch<ProbeMatrixItem[]>(
    `/api/v1/probes/${encodeURIComponent(id)}/matrix?from=${fromTS}&to=${toTS}`,
    signal ? { signal } : undefined,
  );
}

export function deleteProbe(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/probes/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchAlertRules(): Promise<AlertRule[]> {
  return apiFetch<AlertRule[]>("/api/v1/alerts/rules");
}

export function createAlertRule(input: {
  name: string;
  metric: AlertMetric;
  operator: AlertOperator;
  threshold: number;
  duration_sec: number;
  selector: SelectorRule;
  channel_ids?: string[];
  probe_task_id?: string;
  notify_recovery: boolean;
}): Promise<AlertRule> {
  return apiFetch<AlertRule>("/api/v1/alerts/rules", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateAlertRule(
  id: string,
  input: {
    name: string;
    metric: AlertMetric;
    operator: AlertOperator;
    threshold: number;
    duration_sec: number;
    selector: SelectorRule;
    channel_ids: string[];
    probe_task_id?: string;
    notify_recovery: boolean;
    enabled: boolean;
  },
): Promise<AlertRule> {
  return apiFetch<AlertRule>(`/api/v1/alerts/rules/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function toggleAlertRule(
  id: string,
  enabled: boolean,
): Promise<{ id: string; enabled: boolean }> {
  return apiFetch(`/api/v1/alerts/rules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
}

export function deleteAlertRule(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/alerts/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function fetchAlertChannels(): Promise<NotificationChannel[]> {
  return apiFetch<NotificationChannel[]>("/api/v1/alerts/channels");
}

export function createAlertChannel(input: {
  name: string;
  kind: ChannelKind;
  config: ChannelConfig;
}): Promise<NotificationChannel> {
  return apiFetch<NotificationChannel>("/api/v1/alerts/channels", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function toggleAlertChannel(
  id: string,
  enabled: boolean,
): Promise<{ id: string; enabled: boolean }> {
  return apiFetch(`/api/v1/alerts/channels/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  });
}

export function updateAlertChannel(
  id: string,
  input: {
    name: string;
    kind?: ChannelKind;
    enabled?: boolean;
    config: ChannelConfig;
  },
): Promise<NotificationChannel> {
  return apiFetch<NotificationChannel>(`/api/v1/alerts/channels/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteAlertChannel(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/alerts/channels/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function testAlertChannel(id: string): Promise<{ status: string }> {
  return apiFetch(`/api/v1/alerts/channels/${encodeURIComponent(id)}/test`, {
    method: "POST",
  });
}

export function fetchAlertEvents(limit = 50, signal?: AbortSignal): Promise<AlertEvent[]> {
  return apiFetch<AlertEvent[]>(
    `/api/v1/alerts/events?limit=${limit}`,
    signal ? { signal } : undefined,
  );
}

export function resolveAlertEvent(id: string): Promise<{ id: string; status: string }> {
  return apiFetch(`/api/v1/alerts/events/${encodeURIComponent(id)}/resolve`, {
    method: "POST",
  });
}

function buildAuditQueryString(query?: AuditLogQuery, extra?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (query?.limit && query.limit > 0) params.set("limit", String(query.limit));
  if (query?.cursor && query.cursor > 0) params.set("cursor", String(query.cursor));
  if (query?.actor?.trim()) params.set("actor", query.actor.trim());
  if (query?.action?.trim()) params.set("action", query.action.trim());
  if (query?.from && query.from > 0) params.set("from", String(query.from));
  if (query?.to && query.to > 0) params.set("to", String(query.to));
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      params.set(k, v);
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export async function fetchAuditLogs(
  query: AuditLogQuery | number = 50,
  signal?: AbortSignal,
): Promise<AuditLogPage> {
  const q: AuditLogQuery = typeof query === "number" ? { limit: query } : query;
  const raw = await apiFetch<AuditLogPage | AuditLogItem[]>(
    `/api/v1/audit-logs${buildAuditQueryString(q)}`,
    signal ? { signal } : undefined,
  );
  if (Array.isArray(raw)) {
    return { items: raw, next_cursor: 0, has_more: false };
  }
  return {
    items: Array.isArray(raw?.items) ? raw.items : [],
    next_cursor: raw?.next_cursor ?? 0,
    has_more: Boolean(raw?.has_more),
  };
}

export function buildAuditLogsCsvUrl(query?: AuditLogQuery): string {
  return `/api/v1/audit-logs${buildAuditQueryString(query, { format: "csv" })}`;
}

export function patchSettings(patch: Partial<SiteSettings>): Promise<SiteSettings> {
  return apiFetch<SiteSettings>("/api/v1/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function uploadBrandingAsset(
  file: File,
  allowCsrfRetry = true,
): Promise<{ url: string; filename: string; size: number }> {
  const csrfToken = await fetchCsrfToken();
  const form = new FormData();
  form.append("file", file);
  const headers: Record<string, string> = {
    "X-Beacon-Request": "1",
  };
  if (csrfToken) {
    headers[CSRF_HEADER_NAME] = csrfToken;
  }
  const res = await fetch("/api/v1/branding/assets", {
    method: "POST",
    credentials: "include",
    headers,
    body: form,
  });

  let payload: ApiResponse<{ url: string; filename: string; size: number }> | null = null;
  try {
    payload = (await res.json()) as ApiResponse<{ url: string; filename: string; size: number }>;
  } catch {
    // ignore
  }
  if (
    allowCsrfRetry &&
    res.status === 403 &&
    payload?.error?.code === "CSRF_TOKEN_REQUIRED"
  ) {
    setCachedCsrfToken(null);
    const refreshed = await fetchCsrfToken(true);
    if (refreshed) {
      return uploadBrandingAsset(file, false);
    }
  }
  if (!res.ok || !payload || !payload.ok || !payload.data) {
    throw new Error(payload?.error?.message || `上传失败 (${res.status})`);
  }
  return payload.data;
}

export function fetchThemes(): Promise<ThemeInfo[]> {
  return apiFetch<ThemeInfo[]>("/api/v1/themes");
}

export function fetchEventHooks(): Promise<EventHook[]> {
  return apiFetch<EventHook[]>("/api/v1/hooks");
}

export function createEventHook(input: {
  name: string;
  url: string;
  events: string[];
  secret?: string;
  enabled?: boolean;
}): Promise<EventHook> {
  return apiFetch<EventHook>("/api/v1/hooks", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateEventHook(
  id: string,
  input: {
    name?: string;
    url?: string;
    events?: string[];
    secret?: string;
    enabled?: boolean;
  },
): Promise<EventHook> {
  return apiFetch<EventHook>(`/api/v1/hooks/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deleteEventHook(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/v1/hooks/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function testEventHook(id: string): Promise<HookDelivery> {
  return apiFetch<HookDelivery>(`/api/v1/hooks/${encodeURIComponent(id)}/test`, {
    method: "POST",
  });
}

export function fetchHookDeliveries(id: string, limit = 50): Promise<HookDelivery[]> {
  return apiFetch<HookDelivery[]>(
    `/api/v1/hooks/${encodeURIComponent(id)}/deliveries?limit=${limit}`,
  );
}

export function fetchApiTokens(): Promise<APIToken[]> {
  return apiFetch<APIToken[]>("/api/v1/tokens");
}

export function createApiToken(input: {
  name: string;
  scopes: string[];
  expires_in_days?: number;
}): Promise<CreateAPITokenResult> {
  return apiFetch<CreateAPITokenResult>("/api/v1/tokens", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function revokeApiToken(id: string): Promise<{ revoked: string }> {
  return apiFetch(`/api/v1/tokens/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export const STREAM_BACKOFF_BASE_MS = 2500;
export const STREAM_BACKOFF_MAX_MS = 30000;

export function computeStreamBackoffDelay(
  attempt: number,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const ceiling = Math.min(
    STREAM_BACKOFF_MAX_MS,
    STREAM_BACKOFF_BASE_MS * Math.pow(2, safeAttempt),
  );
  const r = Math.min(1, Math.max(0, random()));
  return Math.round(r * ceiling);
}

export interface ConnectStreamOptions {
  random?: () => number;
}

export function connectStream(
  onMessage: (msg: WsStreamMessage) => void,
  onStatus?: (connected: boolean) => void,
  options?: ConnectStreamOptions,
): () => void {
  const random = options?.random ?? Math.random;
  let closed = false;
  let ws: WebSocket | null = null;
  let es: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let wsFailures = 0;
  let backoffAttempt = 0;

  const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleReconnect = (nextFn: () => void) => {
    clearRetryTimer();
    if (closed || isOffline()) return;
    const delay = computeStreamBackoffDelay(backoffAttempt, random);
    backoffAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!closed && !isOffline()) {
        nextFn();
      }
    }, delay);
  };

  const openSSE = () => {
    if (closed || isOffline()) return;
    if (typeof EventSource === "undefined") {
      scheduleReconnect(openWS);
      return;
    }
    const currentEs = new EventSource("/api/v1/stream", { withCredentials: true });
    es = currentEs;
    currentEs.onopen = () => {
      if (es !== currentEs || closed) return;
      wsFailures = 0;
      backoffAttempt = 0;
      onStatus?.(true);
    };
    const handleSnapshot = (ev: MessageEvent) => {
      if (es !== currentEs || closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as WsStreamMessage;
        onMessage(msg);
      } catch {
        // ignore malformed frames
      }
    };
    currentEs.addEventListener("snapshot", handleSnapshot);
    currentEs.onmessage = handleSnapshot;
    currentEs.onerror = () => {
      if (es !== currentEs) return;
      es = null;
      currentEs.close();
      onStatus?.(false);
      if (!closed) {
        scheduleReconnect(openWS);
      }
    };
  };

  const openWS = () => {
    if (closed || isOffline()) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws/stream`;
    let opened = false;
    const currentWs = new WebSocket(url);
    ws = currentWs;

    currentWs.onopen = () => {
      if (ws !== currentWs || closed) return;
      opened = true;
      wsFailures = 0;
      backoffAttempt = 0;
      onStatus?.(true);
    };
    currentWs.onmessage = (ev) => {
      if (ws !== currentWs || closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as WsStreamMessage;
        onMessage(msg);
      } catch {
        // ignore malformed frames
      }
    };
    currentWs.onclose = () => {
      if (ws !== currentWs) return;
      ws = null;
      onStatus?.(false);
      if (closed) return;
      if (!opened) {
        wsFailures += 1;
      }
      if (wsFailures >= 2) {
        wsFailures = 0;
        scheduleReconnect(openSSE);
      } else {
        scheduleReconnect(openWS);
      }
    };
    currentWs.onerror = () => {
      if (ws !== currentWs) return;
      currentWs.close();
    };
  };

  const handleOffline = () => {
    if (closed) return;
    clearRetryTimer();
    if (ws) {
      const activeWs = ws;
      ws = null;
      activeWs.close();
      onStatus?.(false);
    }
    if (es) {
      const activeEs = es;
      es = null;
      activeEs.close();
      onStatus?.(false);
    }
  };

  const handleOnline = () => {
    if (closed || isOffline()) return;
    clearRetryTimer();
    if (!ws && !es) {
      backoffAttempt = 0;
      wsFailures = 0;
      openWS();
    }
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
  }

  if (isOffline()) {
    onStatus?.(false);
  } else {
    openWS();
  }

  return () => {
    closed = true;
    clearRetryTimer();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    }
    if (ws) {
      const activeWs = ws;
      ws = null;
      activeWs.close();
    }
    if (es) {
      const activeEs = es;
      es = null;
      activeEs.close();
    }
    onStatus?.(false);
  };
}
