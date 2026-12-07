/* eslint-disable @typescript-eslint/no-explicit-any */

let currentBotId = (() => {
  try {
    return localStorage.getItem('pa.web.activeBotId') || 'primary';
  } catch {
    return 'primary';
  }
})();

export function getActiveBotId(): string {
  return currentBotId;
}

export function setActiveBotId(botId: string): void {
  currentBotId = botId || 'primary';
  try {
    localStorage.setItem('pa.web.activeBotId', currentBotId);
  } catch {
    // ignore storage quota errors
  }
}

async function requestJson<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      'X-Bot-Id': currentBotId,
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as any).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export interface TrialStatusResponse {
  activeTrial: string | null;
  canRollback: boolean;
  requiresRestart?: boolean;
  rolledBackNeedsRestart?: boolean;
  trialStartedAt?: string | null;
  expiresAt?: string | null;
  unavailable?: boolean;
  error?: string;
}

export const api = {
  // Multi-Bot Isolation
  listBots: () => requestJson<any>('/api/bots').catch(() => ({ bots: [] })),
  createBot: (payload: { name: string; bio?: string; colorKey?: string }) =>
    requestJson<any>('/api/bots', { method: 'POST', body: JSON.stringify(payload) }),
  updateBot: (botId: string, payload: Record<string, unknown>) =>
    requestJson<any>(`/api/bots/${encodeURIComponent(botId)}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  // Core System & Legacy Connections
  getStatus: () => requestJson<any>('/api/status'),
  getConnections: () => requestJson<any>('/api/settings/connections'),
  updateConnections: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/settings/connections', { method: 'PUT', body: JSON.stringify(payload) }),
  clearRestorePause: () => requestJson<any>('/api/system/clear-restore-pause', { method: 'POST' }),
  setBackgroundPause: (paused: boolean) =>
    requestJson<any>('/api/system/background-pause', { method: 'POST', body: JSON.stringify({ paused }) }),

  // Kernel Outermost Emergency Trial Guard
  getTrialStatus: (): Promise<TrialStatusResponse> =>
    requestJson<TrialStatusResponse>('/api/kernel/trial-status').catch((err) => ({
      activeTrial: null,
      canRollback: false,
      unavailable: true,
      error: err instanceof Error ? err.message : String(err),
    })),
  emergencyRollbackTrial: () =>
    requestJson<any>('/api/kernel/rollback-trial', { method: 'POST', body: JSON.stringify({}) }),
  verifyAuthToken: (token: string) =>
    requestJson<{ valid: boolean; sessionId: string | null; scope: string | null; reason?: string }>(
      `/api/auth/verify?token=${encodeURIComponent(token)}`
    ),

  // Autonomy & 3-Slot Models
  getAutonomySettings: () => requestJson<any>('/api/settings/autonomy').catch(() => null),
  updateAutonomySettings: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/settings/autonomy', { method: 'PUT', body: JSON.stringify(payload) }),
  getModelSettings: () => requestJson<any>('/api/settings/models'),
  updateModelSettings: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/settings/models', { method: 'PUT', body: JSON.stringify(payload) }),
  setSecret: (key: string, value: string) =>
    requestJson<any>('/api/settings/secrets', { method: 'POST', body: JSON.stringify({ key, value }) }),
  deleteSecret: (key: string) =>
    requestJson<any>(`/api/settings/secrets/${encodeURIComponent(key)}`, { method: 'DELETE' }),

  // Chat, Sessions & Side Chats
  getMainChat: () => requestJson<any>('/api/chat/main'),
  listSessions: (kind?: string) =>
    requestJson<any>(kind ? `/api/sessions?kind=${encodeURIComponent(kind)}` : '/api/sessions'),
  createSession: (payload: Record<string, unknown> = {}) =>
    requestJson<any>('/api/sessions', { method: 'POST', body: JSON.stringify(payload) }),
  getSessionMessages: (sessionId: string) =>
    requestJson<any>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`),
  sendMessage: (sessionId: string, payload: Record<string, unknown>) =>
    requestJson<any>(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  abortSession: (sessionId: string) =>
    requestJson<any>(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, { method: 'POST' }),

  listSideChats: (parentSessionId?: string) =>
    requestJson<any>(
      parentSessionId
        ? `/api/side-chats?parentSessionId=${encodeURIComponent(parentSessionId)}`
        : '/api/side-chats'
    ),
  createSideChat: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/side-chats', { method: 'POST', body: JSON.stringify(payload) }),
  distillSideChat: (sessionId: string, payload: Record<string, unknown> = {}) =>
    requestJson<any>(`/api/side-chats/${encodeURIComponent(sessionId)}/distill`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Identity Markdown Archive
  listIdentity: () => requestJson<any>('/api/identity'),
  getIdentityDoc: (docKey: string) => requestJson<any>(`/api/identity/${encodeURIComponent(docKey)}`),
  updateIdentityDoc: (docKey: string, content: string, rationale?: string) =>
    requestJson<any>(`/api/identity/${encodeURIComponent(docKey)}`, {
      method: 'PUT',
      body: JSON.stringify({ content, rationale }),
    }),
  rollbackIdentityDoc: (docKey: string, targetVersion: number) =>
    requestJson<any>(`/api/identity/${encodeURIComponent(docKey)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ targetVersion }),
    }),
  resolveIdentityProposal: (id: string, action: 'approve' | 'reject') =>
    requestJson<any>(
      `/api/identity/proposals/${encodeURIComponent(id)}/${action === 'approve' ? 'approve' : 'reject'}`,
      { method: 'POST', body: JSON.stringify({}) }
    ),

  // Local Skills
  listSkills: () => requestJson<any>('/api/skills').catch(() => ({ skills: [] })),
  getSkill: (slug: string) => requestJson<any>(`/api/skills/${encodeURIComponent(slug)}`),
  upsertSkill: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/skills', { method: 'POST', body: JSON.stringify(payload) }),
  patchSkill: (slug: string, payload: Record<string, unknown>) =>
    requestJson<any>(`/api/skills/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Moments & Wake Queue
  listMoments: () => requestJson<any>('/api/moments'),
  triggerWake: (kind: 'free' | 'event' = 'free') =>
    requestJson<any>('/api/moments/wake', { method: 'POST', body: JSON.stringify({ kind }) }),
  reactMoment: (id: string, reaction: string) =>
    requestJson<any>(`/api/moments/${encodeURIComponent(id)}/react`, {
      method: 'POST',
      body: JSON.stringify({ reaction }),
    }),
  momentToSideChat: (id: string, parentSessionId: string) =>
    requestJson<any>(`/api/moments/${encodeURIComponent(id)}/side-chat`, {
      method: 'POST',
      body: JSON.stringify({ parentSessionId }),
    }),
  momentToSpace: (id: string, spaceId?: string) =>
    requestJson<any>(`/api/moments/${encodeURIComponent(id)}/to-space`, {
      method: 'POST',
      body: JSON.stringify({ spaceId }),
    }),
  listWakeEvents: () => requestJson<any>('/api/wake-events').catch(() => ({ wakeEvents: [] })),
  scheduleWakeEvent: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/wake-events', { method: 'POST', body: JSON.stringify(payload) }),
  cancelWakeEvent: (id: string) =>
    requestJson<{ cancelled: boolean }>(`/api/wake-events/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Spaces & Unified Work
  listSpaces: (owner?: string) =>
    requestJson<any>(owner ? `/api/spaces?owner=${encodeURIComponent(owner)}` : '/api/spaces'),
  createSpace: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/spaces', { method: 'POST', body: JSON.stringify(payload) }),
  getSpaceDetail: (id: string) => requestJson<any>(`/api/spaces/${encodeURIComponent(id)}`),
  updateSpace: (id: string, payload: Record<string, unknown>) =>
    requestJson<any>(`/api/spaces/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  updateSpaceChecklist: (id: string, checklist: unknown[]) =>
    requestJson<any>(`/api/spaces/${encodeURIComponent(id)}/checklist`, {
      method: 'POST',
      body: JSON.stringify({ checklist }),
    }),

  listWork: () => requestJson<any>('/api/work'),
  spawnWork: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/work/spawn', { method: 'POST', body: JSON.stringify(payload) }),
  getWorkDetail: (id: string) => requestJson<any>(`/api/work/${encodeURIComponent(id)}`),
  controlWork: (id: string, action: string, note?: string) =>
    requestJson<any>(`/api/work/${encodeURIComponent(id)}/control`, {
      method: 'POST',
      body: JSON.stringify({ action, note }),
    }),

  // Out-of-Band Approvals (Inbox)
  listInbox: () => requestJson<any>('/api/inbox?status=pending'),
  listAllApprovals: () => requestJson<any>('/api/inbox').catch(() => ({ approvals: [] })),
  approveInbox: (id: string, note?: string, continueInChat = false) =>
    requestJson<any>(`/api/inbox/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ note, continueInChat }),
    }),
  rejectInbox: (id: string, note?: string) =>
    requestJson<any>(`/api/inbox/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  resolveUnknown: (id: string, outcome: string, note?: string) =>
    requestJson<any>(`/api/inbox/${encodeURIComponent(id)}/resolve-unknown`, {
      method: 'POST',
      body: JSON.stringify({ outcome, note }),
    }),

  // Memories, Open Loops, Tools, MCP, Routines, Backups, Launchd
  listMemories: (q = '') =>
    requestJson<any>(q ? `/api/memories?q=${encodeURIComponent(q)}` : '/api/memories'),
  correctMemory: (id: string, correctedTruth: string) =>
    requestJson<any>(`/api/memories/${encodeURIComponent(id)}/correct`, {
      method: 'POST',
      body: JSON.stringify({ correctedTruth }),
    }),
  privacyPurgeMemory: (id: string) =>
    requestJson<any>(`/api/memories/${encodeURIComponent(id)}/privacy-purge`, { method: 'DELETE' }),
  listOpenLoops: () => requestJson<any>('/api/open-loops'),
  addOpenLoop: (title: string, details = '') =>
    requestJson<any>('/api/open-loops', { method: 'POST', body: JSON.stringify({ title, details }) }),
  updateOpenLoop: (id: string, status: string) =>
    requestJson<any>(`/api/open-loops/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  listTools: () => requestJson<any>('/api/tools'),
  updateToolPolicy: (name: string, mode: string, enabled: boolean) =>
    requestJson<any>(`/api/tools/${encodeURIComponent(name)}/policy`, {
      method: 'PUT',
      body: JSON.stringify({ mode, enabled }),
    }),
  listMcp: () => requestJson<any>('/api/mcp'),
  registerMcp: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/mcp', { method: 'POST', body: JSON.stringify(payload) }),
  enableMcp: (id: string) => requestJson<any>(`/api/mcp/${encodeURIComponent(id)}/enable`, { method: 'POST' }),
  disableMcp: (id: string) => requestJson<any>(`/api/mcp/${encodeURIComponent(id)}/disable`, { method: 'POST' }),

  listRoutines: () => requestJson<any>('/api/routines'),
  toggleRoutine: (id: string, enabled: boolean) =>
    requestJson<any>(`/api/routines/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  runRoutineNow: (id: string) => requestJson<any>(`/api/routines/${encodeURIComponent(id)}/run-now`, { method: 'POST' }),
  listBackups: () => requestJson<any>('/api/backups'),
  createBackup: (reason = 'manual') =>
    requestJson<any>('/api/backups', { method: 'POST', body: JSON.stringify({ reason }) }),
  verifyBackup: (filename: string) =>
    requestJson<any>('/api/backups/verify', { method: 'POST', body: JSON.stringify({ filename }) }),
  restoreBackup: (filename: string) =>
    requestJson<any>('/api/backups/restore', { method: 'POST', body: JSON.stringify({ filename }) }),

  getLaunchd: () => requestJson<any>('/api/system/launchd'),
  installLaunchd: () => requestJson<any>('/api/system/launchd/install', { method: 'POST' }),
  uninstallLaunchd: () => requestJson<any>('/api/system/launchd/uninstall', { method: 'POST' }),

  // Lab & Provenance
  getTraces: (limit = 60) => requestJson<any>(`/api/traces?limit=${limit}`),
  getLabOverview: () => requestJson<any>('/api/lab/overview').catch(() => null),
  getDay0Snapshot: () => requestJson<any>('/api/lab/day0-snapshot').catch(() => null),
  createDay0Snapshot: (allowMock = false) =>
    requestJson<any>('/api/lab/day0-snapshot', {
      method: 'POST',
      body: JSON.stringify({ allowMock }),
    }),
  getExperimentPatch: (id: string) =>
    requestJson<any>(`/api/lab/experiments/${encodeURIComponent(id)}/patch`).catch(() => ({ diffText: '' })),
  runLabSuite: (suite: string | string[] = 'all') =>
    requestJson<any>('/api/lab/suites/run', {
      method: 'POST',
      body: JSON.stringify(suite === 'all' ? {} : { suites: Array.isArray(suite) ? suite : [suite] }),
    }),
  runMemorySelfEvolution: (options: Record<string, unknown> = {}) =>
    requestJson<any>('/api/lab/experiments/memory-retrieval', { method: 'POST', body: JSON.stringify(options) }),
  finishTrial: (id: string, action: 'promote' | 'revert_inconclusive' | 'rollback') =>
    requestJson<any>(`/api/lab/experiments/${encodeURIComponent(id)}/finish-trial`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  promoteExperiment: (id: string, note?: string) =>
    requestJson<any>(`/api/lab/experiments/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
      body: JSON.stringify({ approveConfirmation: true, note }),
    }),
  rollbackExperiment: (id: string) =>
    requestJson<any>(`/api/lab/experiments/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  // Sandbox Workspace & Egress Diff Delivery Gate
  getSandboxStatus: () => requestJson<any>('/api/sandbox/status').catch(() => null),
  getSpaceSandbox: (spaceId: string) =>
    requestJson<any>(`/api/spaces/${encodeURIComponent(spaceId)}/sandbox`).catch(() => null),
  proposeSpaceSandboxDiff: (spaceId: string, summary?: string) =>
    requestJson<any>(`/api/spaces/${encodeURIComponent(spaceId)}/sandbox/propose`, {
      method: 'POST',
      body: JSON.stringify(summary ? { summary } : {}),
    }),
  resetSpaceSandbox: (spaceId: string) =>
    requestJson<any>(`/api/spaces/${encodeURIComponent(spaceId)}/sandbox/reset`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  listSandboxDeliveries: (params?: { status?: string; spaceId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.spaceId) qs.set('spaceId', params.spaceId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<any>(`/api/sandbox/deliveries${suffix}`).catch(() => ({ deliveries: [] }));
  },
  applySandboxDelivery: (id: string) =>
    requestJson<any>(`/api/sandbox/deliveries/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  discardSandboxDelivery: (id: string, resetSandbox = false) =>
    requestJson<any>(`/api/sandbox/deliveries/${encodeURIComponent(id)}/discard`, {
      method: 'POST',
      body: JSON.stringify({ resetSandbox }),
    }),

  // Fast Path Event Routing & Thread Subscriptions
  ingestTriggerEvent: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/events/trigger', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getFastPathStatus: () => requestJson<any>('/api/fast-path/status').catch(() => null),
  listFastPathRules: () => requestJson<any>('/api/fast-path/rules').catch(() => ({ rules: [] })),
  createFastPathRule: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/fast-path/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleFastPathRule: (id: string, enabled: boolean) =>
    requestJson<any>(`/api/fast-path/rules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  deleteFastPathRule: (id: string) =>
    requestJson<any>(`/api/fast-path/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listFastPathThreads: (status?: string) =>
    requestJson<any>(
      status ? `/api/fast-path/threads?status=${encodeURIComponent(status)}` : '/api/fast-path/threads'
    ).catch(() => ({ subscriptions: [] })),
  subscribeFastPathThread: (payload: Record<string, unknown>) =>
    requestJson<any>('/api/fast-path/threads', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateFastPathThreadStatus: (id: string, status: 'active' | 'paused' | 'closed') =>
    requestJson<any>(`/api/fast-path/threads/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  deleteFastPathThread: (id: string) =>
    requestJson<any>(`/api/fast-path/threads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listFastPathEvents: (limit = 20, route?: string) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (route) qs.set('route', route);
    return requestJson<any>(`/api/fast-path/events?${qs.toString()}`).catch(() => ({ events: [] }));
  },

  // User-Initiated Workspace File Ingestion
  importUploadFile: (filename: string, content: string) =>
    requestJson<any>('/api/workspace/import-upload', {
      method: 'POST',
      body: JSON.stringify({ filename, content }),
    }),
  importLocalPath: (hostPath: string) =>
    requestJson<any>('/api/workspace/import-local-path', {
      method: 'POST',
      body: JSON.stringify({ hostPath }),
    }),
};
