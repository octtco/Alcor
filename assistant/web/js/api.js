async function requestJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  // Core System & Legacy Connections
  getStatus: () => requestJson("/api/status"),
  getConnections: () => requestJson("/api/settings/connections"),
  updateConnections: (payload) =>
    requestJson("/api/settings/connections", { method: "PUT", body: JSON.stringify(payload) }),
  clearRestorePause: () => requestJson("/api/system/clear-restore-pause", { method: "POST" }),
  setBackgroundPause: (paused) =>
    requestJson("/api/system/background-pause", { method: "POST", body: JSON.stringify({ paused }) }),

  // Kernel Outermost Emergency Trial Guard (survives src/agent runtime errors)
  getTrialStatus: () =>
    requestJson("/api/kernel/trial-status").catch((err) => ({
      activeTrial: null,
      canRollback: false,
      unavailable: true,
      error: err instanceof Error ? err.message : String(err),
    })),
  emergencyRollbackTrial: () =>
    requestJson("/api/kernel/rollback-trial", { method: "POST", body: JSON.stringify({}) }),
  verifyAuthToken: (token) =>
    requestJson(`/api/auth/verify?token=${encodeURIComponent(token)}`),

  // Autonomy Presets, Sub-toggles & 3-Slot Model Router (v0.2.1)
  getAutonomySettings: () => requestJson("/api/settings/autonomy").catch(() => null),
  updateAutonomySettings: (payload) =>
    requestJson("/api/settings/autonomy", { method: "PUT", body: JSON.stringify(payload) }),
  getModelSettings: () => requestJson("/api/settings/models"),
  updateModelSettings: (payload) =>
    requestJson("/api/settings/models", { method: "PUT", body: JSON.stringify(payload) }),
  setSecret: (key, value) =>
    requestJson("/api/settings/secrets", { method: "POST", body: JSON.stringify({ key, value }) }),
  deleteSecret: (key) =>
    requestJson(`/api/settings/secrets/${encodeURIComponent(key)}`, { method: "DELETE" }),

  // Continuous Main Chat, Sessions & Side Chats
  getMainChat: () => requestJson("/api/chat/main"),
  listSessions: (kind) =>
    requestJson(kind ? `/api/sessions?kind=${encodeURIComponent(kind)}` : "/api/sessions"),
  createSession: (payload = {}) =>
    requestJson("/api/sessions", { method: "POST", body: JSON.stringify(payload) }),
  getSessionMessages: (sessionId) =>
    requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/messages`),
  sendMessage: (sessionId, payload) =>
    requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  abortSession: (sessionId) =>
    requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, { method: "POST" }),

  listSideChats: (parentSessionId) =>
    requestJson(
      parentSessionId
        ? `/api/side-chats?parentSessionId=${encodeURIComponent(parentSessionId)}`
        : "/api/side-chats"
    ),
  createSideChat: (payload) =>
    requestJson("/api/side-chats", { method: "POST", body: JSON.stringify(payload) }),
  distillSideChat: (sessionId, payload = {}) =>
    requestJson(`/api/side-chats/${encodeURIComponent(sessionId)}/distill`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Identity Markdown Archive (SOUL.md / STYLE.md / USER.md / AGENTS.md)
  listIdentity: () => requestJson("/api/identity"),
  getIdentityDoc: (docKey) => requestJson(`/api/identity/${encodeURIComponent(docKey)}`),
  updateIdentityDoc: (docKey, content, rationale) =>
    requestJson(`/api/identity/${encodeURIComponent(docKey)}`, {
      method: "PUT",
      body: JSON.stringify({ content, rationale }),
    }),
  rollbackIdentityDoc: (docKey, targetVersion) =>
    requestJson(`/api/identity/${encodeURIComponent(docKey)}/rollback`, {
      method: "POST",
      body: JSON.stringify({ targetVersion }),
    }),
  resolveIdentityProposal: (id, action) =>
    requestJson(
      `/api/identity/proposals/${encodeURIComponent(id)}/${action === "approve" ? "approve" : "reject"}`,
      { method: "POST", body: JSON.stringify({}) }
    ),

  // Self-Generated Local Skills Layer (data/assistant/skills/)
  listSkills: () => requestJson("/api/skills").catch(() => ({ skills: [] })),
  getSkill: (slug) => requestJson(`/api/skills/${encodeURIComponent(slug)}`),
  upsertSkill: (payload) =>
    requestJson("/api/skills", { method: "POST", body: JSON.stringify(payload) }),
  patchSkill: (slug, payload) =>
    requestJson(`/api/skills/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // Moments Feed, Exploration Wake & Follow-up Wake Queue
  listMoments: () => requestJson("/api/moments"),
  triggerWake: (kind = "free") =>
    requestJson("/api/moments/wake", { method: "POST", body: JSON.stringify({ kind }) }),
  reactMoment: (id, reaction) =>
    requestJson(`/api/moments/${encodeURIComponent(id)}/react`, {
      method: "POST",
      body: JSON.stringify({ reaction }),
    }),
  momentToSideChat: (id, parentSessionId) =>
    requestJson(`/api/moments/${encodeURIComponent(id)}/side-chat`, {
      method: "POST",
      body: JSON.stringify({ parentSessionId }),
    }),
  momentToSpace: (id, spaceId) =>
    requestJson(`/api/moments/${encodeURIComponent(id)}/to-space`, {
      method: "POST",
      body: JSON.stringify({ spaceId }),
    }),
  listWakeEvents: () => requestJson("/api/wake-events").catch(() => ({ events: [] })),
  scheduleWakeEvent: (payload) =>
    requestJson("/api/wake-events", { method: "POST", body: JSON.stringify(payload) }),
  cancelWakeEvent: (id) =>
    requestJson(`/api/wake-events/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Spaces Canvas (User Projects + Her Study Room owner='agent') & Unified Worker
  listSpaces: (owner) =>
    requestJson(owner ? `/api/spaces?owner=${encodeURIComponent(owner)}` : "/api/spaces"),
  createSpace: (payload) =>
    requestJson("/api/spaces", { method: "POST", body: JSON.stringify(payload) }),
  getSpaceDetail: (id) => requestJson(`/api/spaces/${encodeURIComponent(id)}`),
  updateSpace: (id, payload) =>
    requestJson(`/api/spaces/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  updateSpaceChecklist: (id, checklist) =>
    requestJson(`/api/spaces/${encodeURIComponent(id)}/checklist`, {
      method: "POST",
      body: JSON.stringify({ checklist }),
    }),

  listWork: () => requestJson("/api/work"),
  spawnWork: (payload) =>
    requestJson("/api/work/spawn", { method: "POST", body: JSON.stringify(payload) }),
  getWorkDetail: (id) => requestJson(`/api/work/${encodeURIComponent(id)}`),
  controlWork: (id, action, note) =>
    requestJson(`/api/work/${encodeURIComponent(id)}/control`, {
      method: "POST",
      body: JSON.stringify({ action, note }),
    }),

  // Sentinel Out-of-Band Approvals (Inbox)
  listInbox: () => requestJson("/api/inbox?status=pending"),
  approveInbox: (id, note) =>
    requestJson(`/api/inbox/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  rejectInbox: (id, note) =>
    requestJson(`/api/inbox/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  resolveUnknown: (id, outcome, note) =>
    requestJson(`/api/inbox/${encodeURIComponent(id)}/resolve-unknown`, {
      method: "POST",
      body: JSON.stringify({ outcome, note }),
    }),

  // Memories, Open Loops, Tools, MCP, Routines & Backups
  listMemories: (q = "") =>
    requestJson(q ? `/api/memories?q=${encodeURIComponent(q)}` : "/api/memories"),
  addMemory: (payload) =>
    requestJson("/api/memories", { method: "POST", body: JSON.stringify(payload) }),
  correctMemory: (id, correctedTruth) =>
    requestJson(`/api/memories/${encodeURIComponent(id)}/correct`, {
      method: "POST",
      body: JSON.stringify({ correctedTruth }),
    }),
  privacyPurgeMemory: (id) =>
    requestJson(`/api/memories/${encodeURIComponent(id)}/privacy-purge`, { method: "DELETE" }),
  listOpenLoops: () => requestJson("/api/open-loops"),
  addOpenLoop: (title, details = "") =>
    requestJson("/api/open-loops", { method: "POST", body: JSON.stringify({ title, details }) }),
  updateOpenLoop: (id, status) =>
    requestJson(`/api/open-loops/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),

  listTools: () => requestJson("/api/tools"),
  updateToolPolicy: (name, mode, enabled) =>
    requestJson(`/api/tools/${encodeURIComponent(name)}/policy`, {
      method: "PUT",
      body: JSON.stringify({ mode, enabled }),
    }),
  listMcp: () => requestJson("/api/mcp"),
  registerMcp: (payload) => requestJson("/api/mcp", { method: "POST", body: JSON.stringify(payload) }),
  enableMcp: (id) => requestJson(`/api/mcp/${encodeURIComponent(id)}/enable`, { method: "POST" }),
  disableMcp: (id) => requestJson(`/api/mcp/${encodeURIComponent(id)}/disable`, { method: "POST" }),

  listRoutines: () => requestJson("/api/routines"),
  toggleRoutine: (id, enabled) =>
    requestJson(`/api/routines/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  runRoutineNow: (id) => requestJson(`/api/routines/${encodeURIComponent(id)}/run-now`, { method: "POST" }),
  listBackups: () => requestJson("/api/backups"),
  createBackup: (reason = "manual") =>
    requestJson("/api/backups", { method: "POST", body: JSON.stringify({ reason }) }),
  verifyBackup: (filename) =>
    requestJson("/api/backups/verify", { method: "POST", body: JSON.stringify({ filename }) }),
  restoreBackup: (filename) =>
    requestJson("/api/backups/restore", { method: "POST", body: JSON.stringify({ filename }) }),

  // Launchd Daemon Management
  getLaunchd: () => requestJson("/api/system/launchd"),
  installLaunchd: () => requestJson("/api/system/launchd/install", { method: "POST" }),
  uninstallLaunchd: () => requestJson("/api/system/launchd/uninstall", { method: "POST" }),

  // Legacy Persona compatibility
  getPersona: () => requestJson("/api/persona"),
  updatePersona: (payload) =>
    requestJson("/api/persona", { method: "PUT", body: JSON.stringify(payload) }),
  rollbackPersona: (version) =>
    requestJson("/api/persona/rollback", { method: "POST", body: JSON.stringify({ version }) }),

  // Full-Lifecycle Provenance, Day 0 Snapshot & RSI Lab (v0.2.1)
  getTraces: (limit = 60) => requestJson(`/api/traces?limit=${limit}`),
  getLabOverview: () => requestJson("/api/lab/overview").catch(() => null),
  getDay0Snapshot: () => requestJson("/api/lab/day0-snapshot").catch(() => null),
  createDay0Snapshot: (allowMock = false) =>
    requestJson("/api/lab/day0-snapshot", {
      method: "POST",
      body: JSON.stringify({ allowMock }),
    }),
  getExperimentPatch: (id) =>
    requestJson(`/api/lab/experiments/${encodeURIComponent(id)}/patch`).catch(() => ({ diffText: "" })),
  runLabSuite: (suite = "all") =>
    requestJson("/api/lab/suites/run", {
      method: "POST",
      body: JSON.stringify(
        suite === "all" ? {} : { suites: Array.isArray(suite) ? suite : [suite] }
      ),
    }),
  runMemorySelfEvolution: (options = {}) =>
    requestJson("/api/lab/experiments/memory-retrieval", { method: "POST", body: JSON.stringify(options) }),
  runCodeTrial: (payload) =>
    requestJson("/api/lab/experiments/code-trial", { method: "POST", body: JSON.stringify(payload) }),
  finishTrial: (id, action) =>
    requestJson(`/api/lab/experiments/${encodeURIComponent(id)}/finish-trial`, {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
  promoteExperiment: (id, note) =>
    requestJson(`/api/lab/experiments/${encodeURIComponent(id)}/promote`, {
      method: "POST",
      body: JSON.stringify({ approveConfirmation: true, note }),
    }),
  rollbackExperiment: (id) =>
    requestJson(`/api/lab/experiments/${encodeURIComponent(id)}/rollback`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
};
