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
  getStatus: () => requestJson("/api/status"),
  getConnections: () => requestJson("/api/settings/connections"),
  updateConnections: (payload) =>
    requestJson("/api/settings/connections", { method: "PUT", body: JSON.stringify(payload) }),
  clearConnectionSecret: (secretKey) =>
    requestJson(`/api/settings/connections/secret/${encodeURIComponent(secretKey)}`, { method: "DELETE" }),
  clearRestorePause: () => requestJson("/api/system/clear-restore-pause", { method: "POST" }),
  setBackgroundPause: (paused) =>
    requestJson("/api/system/background-pause", { method: "POST", body: JSON.stringify({ paused }) }),

  listSessions: (kind) => requestJson(kind ? `/api/sessions?kind=${encodeURIComponent(kind)}` : "/api/sessions"),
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

  // Work Sessions & Artifacts
  listWork: () => requestJson("/api/work"),
  spawnWork: (payload) => requestJson("/api/work/spawn", { method: "POST", body: JSON.stringify(payload) }),
  getWorkDetail: (id) => requestJson(`/api/work/${encodeURIComponent(id)}`),
  controlWork: (id, action, note) =>
    requestJson(`/api/work/${encodeURIComponent(id)}/control`, {
      method: "POST",
      body: JSON.stringify({ action, note }),
    }),

  // Inbox Approvals
  listInbox: () => requestJson("/api/inbox?status=pending"),
  approveInbox: (id, note) =>
    requestJson(`/api/inbox/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify({ note }) }),
  rejectInbox: (id, note) =>
    requestJson(`/api/inbox/${encodeURIComponent(id)}/reject`, { method: "POST", body: JSON.stringify({ note }) }),
  resolveUnknown: (id, outcome, note) =>
    requestJson(`/api/inbox/${encodeURIComponent(id)}/resolve-unknown`, {
      method: "POST",
      body: JSON.stringify({ outcome, note }),
    }),

  // Persona
  getPersona: () => requestJson("/api/persona"),
  updatePersona: (payload) =>
    requestJson("/api/persona", { method: "PUT", body: JSON.stringify(payload) }),
  rollbackPersona: (version) =>
    requestJson("/api/persona/rollback", { method: "POST", body: JSON.stringify({ version }) }),

  // Memories & Open Loops
  listMemories: () => requestJson("/api/memories"),
  correctMemory: (id, correctedTruth) =>
    requestJson(`/api/memories/${encodeURIComponent(id)}/correct`, {
      method: "POST",
      body: JSON.stringify({ correctedTruth }),
    }),
  privacyPurgeMemory: (id) =>
    requestJson(`/api/memories/${encodeURIComponent(id)}/privacy-purge`, { method: "DELETE" }),
  listOpenLoops: () => requestJson("/api/open-loops"),
  addOpenLoop: (title) => requestJson("/api/open-loops", { method: "POST", body: JSON.stringify({ title }) }),
  updateOpenLoop: (id, status) =>
    requestJson(`/api/open-loops/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) }),

  // Tools & MCP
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

  // Routines, Budget, Backups & Audit
  listRoutines: () => requestJson("/api/routines"),
  toggleRoutine: (id, enabled) =>
    requestJson(`/api/routines/${encodeURIComponent(id)}/toggle`, { method: "POST", body: JSON.stringify({ enabled }) }),
  runRoutineNow: (id) => requestJson(`/api/routines/${encodeURIComponent(id)}/run-now`, { method: "POST" }),
  listBackups: () => requestJson("/api/backups"),
  createBackup: (reason = "manual") =>
    requestJson("/api/backups", { method: "POST", body: JSON.stringify({ reason }) }),
  verifyBackup: (filename) =>
    requestJson("/api/backups/verify", { method: "POST", body: JSON.stringify({ filename }) }),
  restoreBackup: (filename) =>
    requestJson("/api/backups/restore", { method: "POST", body: JSON.stringify({ filename }) }),
  listAudit: (limit = 40) => requestJson(`/api/audit?limit=${limit}`),
};
