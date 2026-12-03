import type { ApiRouterDeps } from "./routes_core.ts";
import { errorResponse, jsonResponse, readJsonBody } from "./http_helpers.ts";
import { getEvolution } from "../../eval/ledger.ts";
type SuiteName = "personalization" | "capability_transfer" | "metacognition" | "persona_regression";

export async function handleLabRoutes(req: Request, url: URL, deps: ApiRouterDeps): Promise<Response | null> {
  const method = req.method.toUpperCase(), pathname = url.pathname;
  if (pathname.startsWith("/api/lab/") && (!deps.labRunner || !deps.ablationSuites)) return errorResponse("Lab unavailable", 503);
  if (pathname === "/api/lab/overview" && method === "GET") return jsonResponse(await deps.labRunner!.overview());
  if (pathname === "/api/lab/suites/run" && method === "POST") {
    const body: { suites?: SuiteName[] } = req.body ? await readJsonBody(req) : {};
    return jsonResponse({ results: await deps.ablationSuites!.run(body.suites) });
  }
  if (pathname === "/api/lab/experiments/memory-retrieval" && method === "POST") {
    const body: { maxCandidates?: number; cooldownDays?: number; newEvidence?: boolean } = req.body ? await readJsonBody(req) : {};
    return jsonResponse(await deps.labRunner!.runMemoryRetrievalSelfEvolution(body));
  }
  const patch = /^\/api\/lab\/experiments\/(exp_[a-f0-9-]+)\/patch$/.exec(pathname);
  if (patch && method === "GET") {
    const id = patch[1]!;
    return jsonResponse({ id, diffText: deps.labRunner!.readExperimentPatch(id) });
  }
  const action = /^\/api\/lab\/experiments\/(exp_[a-f0-9-]+)\/(promote|rollback)$/.exec(pathname);
  if (action && method === "POST") {
    if (action[2] === "promote") {
      const body: { approveConfirmation?: boolean; note?: string } = req.body ? await readJsonBody(req) : {};
      if (body.approveConfirmation === true) {
        const row = getEvolution(deps.db, action[1]!);
        if (!row || row.decision !== "candidate_pending" || row.verdict !== "improved" || !row.approvalId)
          throw new Error("Experiment not eligible for promotion");
        const approval = deps.toolGateway.ledger.getApproval(row.approvalId);
        if (approval?.kind !== "confirmation" || approval.status !== "pending" ||
          approval.bindingHash !== row.candidatePatchHash) throw new Error("Bound promotion approval required");
        deps.toolGateway.ledger.resolveApproval(row.approvalId, "approved", body.note);
        deps.runtime.emit({ type: "inbox.updated", approvalId: row.approvalId });
      }
    }
    const experiment = action[2] === "promote"
      ? deps.labRunner!.promoteExperiment(action[1]!) : deps.labRunner!.rollbackExperiment(action[1]!);
    return jsonResponse({ experiment });
  }
  if (pathname.startsWith("/api/lab/")) return errorResponse("Lab route not found", 404);
  return null;
}
