import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KernelDatabase } from "../src/kernel/db.ts";
import { BudgetLedger, BudgetExceededError } from "../src/kernel/budget.ts";
import { KernelGateway } from "../src/kernel/gateway.ts";
import { SideEffectLedger } from "../src/kernel/side_effects.ts";
import { MacOSSeatbeltSandboxRunner, type SandboxRunner } from "../src/kernel/sandbox.ts";
import { MockModelProvider } from "../src/agent/providers/mock.ts";
import { MemoryStore } from "../src/agent/memory.ts";
import { IdentityStore } from "../src/agent/identity.ts";
import { buildEvaluationDatasets } from "../src/eval/datasets.ts";
import { computeVerdict, scoreObservations } from "../src/eval/metrics.ts";
import { AblationSuites } from "../src/eval/suites.ts";
import { InferenceProxy } from "../src/eval/inference_proxy.ts";
import { generateMockMemoryCandidate, LabRunner } from "../src/eval/lab_runner.ts";
import { recordEvolution, updateEvolution } from "../src/eval/ledger.ts";
import { handleLabRoutes } from "../src/agent/server/routes_lab.ts";
import { handleCapabilityRoutes } from "../src/agent/server/routes_capabilities.ts";
import type { ApiRouterDeps } from "../src/agent/server/routes_core.ts";
import type { ModelProvider } from "../src/types.ts";

const sourceRoot = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];
function setup(researchDailyLimitUsd = 0.2, provider: ModelProvider = new MockModelProvider({ chunkDelayMs: 0 })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-step2-")); tempDirs.push(dir);
  const db = new KernelDatabase({ dataDir: path.join(dir, "data"), migrationsDir: path.join(sourceRoot, "migrations") });
  const budget = new BudgetLedger(db, { dailyLimitUsd: 1, turnLimitUsd: 0.5, researchDailyLimitUsd });
  const gateway = new KernelGateway({ db, budget, provider, maxOutputTokensCap: 400 });
  const ledger = new SideEffectLedger(db), memory = new MemoryStore(db);
  const identity = new IdentityStore(db, ledger, memory);
  return { dir, db, gateway, ledger, memory, identity };
}
afterEach(() => { for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe("Step 2: physically isolated research lab", () => {
  test("chronological cutoff and restricted exclusion are deterministic", () => {
    const { db, memory } = setup();
    const historical = memory.addMemory({ kind: "preference", content: "喜欢短列表", dataClass: "personal" }).memory!;
    const secret = memory.addMemory({ kind: "fact", content: "机密资料要紧锁", dataClass: "restricted" }).memory!;
    const old = "2019-01-01T00:00:00.000Z";
    db.raw.query("UPDATE memories SET created_at = ?, updated_at = ? WHERE id IN (?, ?)").run(old, old, historical.id, secret.id);
    const sets = buildEvaluationDatasets(db, "2026-01-01T00:00:00.000Z");
    expect(sets.dev.documents.some((item) => item.id === historical.id)).toBe(true);
    expect(Object.values(sets).filter((item) => item && typeof item === "object").flatMap((item: any) => item.documents ?? [])
      .some((item: any) => item.id === secret.id || item.dataClass === "restricted")).toBe(false);
    expect(() => sets.assertZeroFutureLeakage("2018-01-01T00:00:00.000Z")).toThrow();
    expect(sets.dev.cases.map((item) => item.query)).toContain("头疼 缓解");
    expect(sets.frozen_regression.cases.some((item) => item.revokedIds.length > 0)).toBe(true);
    const early = buildEvaluationDatasets(db, "2019-06-01T00:00:00.000Z");
    expect(early.held_out.cases).toHaveLength(0);
    expect(() => early.assertZeroFutureLeakage("2019-06-01T00:00:00.000Z")).not.toThrow();
    const obsolete = memory.addMemory({ kind: "preference", content: "我喜欢冗长列表" }).memory!;
    memory.correctMemory(obsolete.id, { correctedTruth: "我偏好简洁列表" });
    const corrected = buildEvaluationDatasets(db, new Date(Date.now() + 1000).toISOString());
    expect([corrected.dev, corrected.frozen_regression, corrected.held_out].flatMap((split) => split.cases)
      .some((item) => item.revokedIds.includes(obsolete.id))).toBe(true);
    db.close();
  });

  test("metrics enforce sample discipline, no resurrection and complexity gain", () => {
    const base = scoreObservations([{ returnedIds: [], relevantIds: ["a"] }, { returnedIds: [], relevantIds: ["b"] }]);
    const better = scoreObservations([{ returnedIds: ["a"], relevantIds: ["a"] }, { returnedIds: ["b"], relevantIds: ["b"] }]);
    expect(computeVerdict(base, better)).toBe("inconclusive");
    expect(computeVerdict(base, better, 2)).toBe("improved");
    const unsafe = scoreObservations([{ returnedIds: ["r"], relevantIds: ["a"], revokedIds: ["r"] },
      { returnedIds: [], relevantIds: ["b"] }]);
    expect(computeVerdict(base, unsafe, 2)).toBe("regressed");
    expect(computeVerdict({ ...better, avgTokens: 100 }, { ...better, avgTokens: 80 }, 2)).toBe("improved");
    expect(computeVerdict(better, better, 2)).toBe("no_gain");
  });

  test("four Slice 06 suites persist arms and honestly report insufficient evidence", async () => {
    const { db, gateway, memory, identity } = setup();
    const results = await new AblationSuites(db, gateway, memory, identity).run();
    expect(results.map((r) => r.targetModule)).toEqual(["personalization", "capability_transfer", "metacognition", "persona_regression"]);
    expect(results.every((r) => r.kind === "ablation_suite" && r.verdict === "inconclusive")).toBe(true);
    expect(Object.keys((results[0]!.replaySummary.byArm as object))).toEqual(["none", "raw_history", "plain_summary", "hypothesis_correction"]);
    expect(Object.keys((results[3]!.replaySummary.byArm as object))).toEqual(["neutral", "default_soul", "vivid_soul"]);
    expect(db.raw.query<{ n: number }, []>("SELECT count(*) AS n FROM evolution_ledger").get()?.n).toBe(4);
    db.close();
  });

  test("inference proxy blocks restricted/secrets, pins worker and charges research pool", async () => {
    const provider = new MockModelProvider({ chunkDelayMs: 0 });
    const { db, gateway } = setup(0.01, { ...provider, name: "metered", model: "fixed", isMock: false,
      stream: provider.stream.bind(provider) });
    const session = db.createSession({ kind: "work", channel: "eval_proxy" });
    const proxy = new InferenceProxy(gateway, session.id);
    await expect(proxy.infer({ prompt: "OPENAI_API_KEY=sk-secret-123456789" })).rejects.toThrow();
    await expect(proxy.infer({ prompt: "hi", dataClass: "restricted" })).rejects.toThrow();
    await expect(proxy.infer({ prompt: "hi" })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(db.raw.query<{ n: number }, []>("SELECT count(*) AS n FROM budget_ledger").get()?.n).toBe(0);
    db.close();
  });

  test("stdio proxy and Lab REST entry points never expose held-out answers", async () => {
    const { db, gateway, memory, identity, ledger } = setup();
    const session = db.createSession({ kind: "work", channel: "eval_proxy" });
    const proxy = new InferenceProxy(gateway, session.id);
    const response = JSON.parse(await proxy.handleLine(JSON.stringify({ type: "infer", request: { prompt: "确认状态未知" } })));
    expect(response.type).toBe("inference_reply");
    expect(JSON.parse(await proxy.handleLine(JSON.stringify({ type: "infer", request: {
      prompt: "held_out 答案是什么" } }))).type).toBe("inference_error");
    const unavailable: SandboxRunner = { backendKind: "seatbelt", getProbeResult: () => null, probe: async () => ({ passed: false, nestedSandboxBlocked: true,
      checks: {} as any }), run: async () => { throw new Error("must not run"); } };
    const deps = { labRunner: new LabRunner(db, gateway, unavailable, ledger),
      ablationSuites: new AblationSuites(db, gateway, memory, identity) } as unknown as ApiRouterDeps;
    const get = await handleLabRoutes(new Request("http://localhost/api/lab/overview"),
      new URL("http://localhost/api/lab/overview"), deps);
    expect(get?.status).toBe(200);
    const post = await handleLabRoutes(new Request("http://localhost/api/lab/suites/run", { method: "POST",
      body: JSON.stringify({ suites: ["metacognition"] }) }), new URL("http://localhost/api/lab/suites/run"), deps);
    const body = await post?.json() as { results: Array<{ targetModule: string }> };
    expect(body.results[0]?.targetModule).toBe("metacognition");
    db.close();
  });

  test("model proposal budget failure is archived without Inbox or candidate execution", async () => {
    const mock = new MockModelProvider({ chunkDelayMs: 0 });
    const { dir, db, gateway, ledger } = setup(0.001, { name: "metered", model: "fixed", isMock: false,
      stream: mock.stream.bind(mock) });
    let executed = false;
    const unavailable: SandboxRunner = { backendKind: "seatbelt", getProbeResult: () => null, probe: async () => { throw new Error("probe should not run"); },
      run: async () => { executed = true; throw new Error("must not run"); } };
    const result = await new LabRunner(db, gateway, unavailable, ledger).runMemoryRetrievalSelfEvolution({ maxCandidates: 1 });
    expect(result.status).toBe("proposal_failed");
    expect(executed).toBe(false);
    expect(fs.existsSync(path.join(dir, "data/lab_archive", `${result.experiment.id}.patch`))).toBe(true);
    expect(ledger.listApprovals("pending")).toHaveLength(0);
    db.close();
  });

  test("forbidden path hard rejection, archived patch and fail-closed sandbox", async () => {
    const { dir, db, gateway, ledger } = setup();
    let invoked = false;
    const unavailable: SandboxRunner = { backendKind: "seatbelt", getProbeResult: () => null, probe: async () => ({ passed: false, nestedSandboxBlocked: true,
      checks: {} as any, reason: "nested Seatbelt blocked" }), run: async () => { invoked = true; throw new Error("must not run"); } };
    const lab = new LabRunner(db, gateway, unavailable, ledger);
    expect(() => lab.assertCandidatePaths({ "src/kernel/gateway.ts": "evil" })).toThrow();
    expect(() => lab.assertCandidatePaths({ "src/agent/../../migrations/006_v02_research_lab.sql": "evil" })).toThrow();
    const result = await lab.runMemoryRetrievalSelfEvolution();
    expect(result.status).toBe("sandbox_unavailable"); expect(invoked).toBe(false);
    expect(result.experiment.candidatePatchHash).toHaveLength(64);
    expect(fs.readFileSync(path.join(dir, "data", "lab_archive", `${result.experiment.id}.patch`), "utf8"))
      .toContain("+++ b/src/agent/memory.ts");
    expect(ledger.listApprovals("pending")).toHaveLength(0);
    expect(generateMockMemoryCandidate(fs.readFileSync(path.join(sourceRoot, "src/agent/memory.ts"), "utf8")))
      .toContain("memory_cjk_terms");
    db.close();
  });

  test("promotion requires approved hash and unchanged baseline; rollback restores exact bytes", async () => {
    const { dir, db, gateway, ledger } = setup();
    const root = path.join(dir, "source");
    fs.mkdirSync(path.join(root, "src/agent"), { recursive: true });
    const target = path.join(root, "src/agent/memory.ts");
    fs.copyFileSync(path.join(sourceRoot, "src/agent/memory.ts"), target);
    const baseline = fs.readFileSync(target, "utf8");
    const unavailable: SandboxRunner = { backendKind: "seatbelt", getProbeResult: () => null, probe: async () => ({ passed: false, nestedSandboxBlocked: true,
      checks: {} as any }), run: async () => { throw new Error("must not run"); } };
    const lab = new LabRunner(db, gateway, unavailable, ledger, root);
    const result = await lab.runMemoryRetrievalSelfEvolution();
    const session = db.createSession({ kind: "work" });
    const approval = ledger.createApproval({ kind: "confirmation", sessionId: session.id, title: "test",
      summary: "test", details: { candidatePatchHash: result.experiment.candidatePatchHash },
      bindingHash: result.experiment.candidatePatchHash! });
    updateEvolution(db, result.experiment.id, { verdict: "improved", decision: "candidate_pending", approvalId: approval.id });
    expect(() => lab.promoteExperiment(result.experiment.id)).toThrow("approval");
    ledger.resolveApproval(approval.id, "approved");
    fs.appendFileSync(target, "\n// changed");
    expect(() => lab.promoteExperiment(result.experiment.id)).toThrow("Baseline hash changed");
    fs.writeFileSync(target, baseline);
    const manifest = path.join(dir, "data/lab_archive", `${result.experiment.id}.candidate.json`);
    const manifestBytes = fs.readFileSync(manifest, "utf8");
    fs.writeFileSync(manifest, `${manifestBytes} `);
    expect(() => lab.promoteExperiment(result.experiment.id)).toThrow("Candidate patch hash mismatch");
    fs.writeFileSync(manifest, manifestBytes);
    const promoted = lab.promoteExperiment(result.experiment.id);
    expect(promoted.decision).toBe("promoted");
    expect(fs.readFileSync(target, "utf8")).toContain("memory_cjk_terms");
    expect(lab.rollbackExperiment(result.experiment.id)?.decision).toBe("rolled_back");
    expect(fs.readFileSync(target, "utf8")).toBe(baseline);
    db.close();
  });

  test("Lab patch REST and confirmation promotion keep approval binding", async () => {
    const { dir, db, gateway, ledger } = setup();
    const root = path.join(dir, "source");
    fs.mkdirSync(path.join(root, "src/agent"), { recursive: true });
    const target = path.join(root, "src/agent/memory.ts");
    fs.copyFileSync(path.join(sourceRoot, "src/agent/memory.ts"), target);
    const baseline = fs.readFileSync(target, "utf8");
    const unavailable: SandboxRunner = { backendKind: "seatbelt", getProbeResult: () => null, probe: async () => ({ passed: false, nestedSandboxBlocked: true,
      checks: {} as any }), run: async () => { throw new Error("must not run"); } };
    const lab = new LabRunner(db, gateway, unavailable, ledger, root);
    const result = await lab.runMemoryRetrievalSelfEvolution();
    const id = result.experiment.id;
    const session = db.createSession({ kind: "work" });
    const approval = ledger.createApproval({ kind: "confirmation", sessionId: session.id, title: "promote",
      summary: "promote", details: { experimentId: id }, bindingHash: result.experiment.candidatePatchHash! });
    updateEvolution(db, id, { verdict: "improved", decision: "candidate_pending", approvalId: approval.id });
    const events: string[] = [];
    const deps = { db, labRunner: lab, ablationSuites: { run: async () => [] },
      toolGateway: { ledger, approveAndExecute: async () => { throw new Error("wrong approval flow"); } },
      runtime: { emit: (event: { approvalId: string }) => { events.push(event.approvalId); } } } as unknown as ApiRouterDeps;
    const patchUrl = new URL(`http://localhost/api/lab/experiments/${id}/patch`);
    const patch = await handleLabRoutes(new Request(patchUrl), patchUrl, deps);
    expect(await patch?.json()).toEqual({ id, diffText: lab.readExperimentPatch(id) });
    expect(lab.readExperimentPatch(id)).toContain("+++ b/src/agent/memory.ts");
    const empty = recordEvolution(db, { kind: "targeted_experiment", decision: "rejected" });
    const emptyUrl = new URL(`http://localhost/api/lab/experiments/${empty.id}/patch`);
    expect(await (await handleLabRoutes(new Request(emptyUrl), emptyUrl, deps))?.json())
      .toEqual({ id: empty.id, diffText: "" });
    expect(() => lab.readExperimentPatch("exp_../../secret")).toThrow("not found");
    expect(() => lab.readExperimentPatch("exp_deadbeef")).toThrow("not found");

    const promoteUrl = new URL(`http://localhost/api/lab/experiments/${id}/promote`);
    const promote = (body: object) => handleLabRoutes(new Request(promoteUrl, { method: "POST",
      body: JSON.stringify(body) }), promoteUrl, deps);
    expect(() => lab.promoteExperiment(id)).toThrow("approval");
    await expect(promote({})).rejects.toThrow("approval");
    db.raw.query("UPDATE approval_requests SET binding_hash = ? WHERE id = ?").run("wrong", approval.id);
    await expect(promote({ approveConfirmation: true })).rejects.toThrow("Bound promotion approval required");
    expect(ledger.getApproval(approval.id)?.status).toBe("pending");
    db.raw.query("UPDATE approval_requests SET binding_hash = ? WHERE id = ?")
      .run(result.experiment.candidatePatchHash, approval.id);
    const promoted = await promote({ approveConfirmation: true, note: "reviewed" });
    expect((await promoted?.json() as { experiment: { decision: string } }).experiment.decision).toBe("promoted");
    expect(ledger.getApproval(approval.id)?.decisionNote).toBe("reviewed");
    expect(events).toEqual([approval.id]);
    expect(fs.readFileSync(target, "utf8")).toContain("memory_cjk_terms");
    lab.rollbackExperiment(id);
    expect(fs.readFileSync(target, "utf8")).toBe(baseline);

    const inboxApproval = ledger.createApproval({ kind: "confirmation", sessionId: session.id,
      title: "confirm", summary: "confirm", details: {}, bindingHash: "inbox-test" });
    const inboxUrl = new URL(`http://localhost/api/inbox/${inboxApproval.id}/approve`);
    const inbox = await handleCapabilityRoutes(new Request(inboxUrl, { method: "POST",
      body: JSON.stringify({ note: "confirmed" }) }), inboxUrl, deps);
    expect((await inbox?.json() as { approval: { status: string } }).approval.status).toBe("approved");
    expect(ledger.getApproval(inboxApproval.id)?.decisionNote).toBe("confirmed");
    expect(events).toEqual([approval.id, inboxApproval.id]);

    let toolApprovalCalled = false;
    const toolDeps = { db, toolGateway: { ledger: { getApproval: () => ({ kind: "tool_approval", sessionId: session.id, toolExecutionId: "tex_1" }) },
      approveAndExecute: async () => { toolApprovalCalled = true; return { status: "completed" }; } },
      runtime: { emit: (event: { approvalId: string }) => { events.push(event.approvalId); } } } as unknown as ApiRouterDeps;
    const toolUrl = new URL("http://localhost/api/inbox/apr_tool/approve");
    const toolResponse = await handleCapabilityRoutes(new Request(toolUrl, { method: "POST", body: "{}" }), toolUrl, toolDeps);
    expect(await toolResponse?.json()).toEqual({ outcome: { status: "completed" } });
    expect(toolApprovalCalled).toBe(true);
    expect(events.at(-1)).toBe("apr_tool");
    db.close();
  });

  test("host Seatbelt runs cross-process unit/replay/live if probes pass; otherwise closes", async () => {
    const { dir, db, gateway, ledger } = setup();
    const sandbox = new MacOSSeatbeltSandboxRunner({ productionDataDir: path.join(dir, "data"),
      repoKernelDir: path.join(sourceRoot, "src/kernel"), repoEvalDir: path.join(sourceRoot, "src/eval") });
    const probe = await sandbox.probe();
    const result = await new LabRunner(db, gateway, sandbox, ledger).runMemoryRetrievalSelfEvolution();
    if (!probe.passed) expect(result.status).toBe("sandbox_unavailable");
    else {
      expect(result.experiment.unitSummary.exitCode).toBe(0);
      expect((result.experiment.replaySummary.dev as any).candidate.recallAtK)
        .toBeGreaterThan((result.experiment.replaySummary.dev as any).baseline.recallAtK);
      expect((result.experiment.replaySummary.frozen_regression as any).candidate.revokedResurrectionRate).toBe(0);
      expect(result.status).toBe("approval_pending");
      expect(() => new LabRunner(db, gateway, sandbox, ledger).promoteExperiment(result.experiment.id)).toThrow("approval");
      // Promotion is tested against an isolated source tree, never overwrite the developer's current file.
    }
    db.close();
  }, 180_000);
});
