import type { KernelDatabase } from "../kernel/db.ts";
import { detectInlineSecretPattern } from "../kernel/egress.ts";

export interface RetrievalDocument {
  id: string;
  content: string;
  kind: "fact" | "preference" | "task_lesson";
  dataClass: "public" | "personal";
  status: "active" | "rejected";
  createdAt: string;
  updatedAt: string;
}
export interface RetrievalCase {
  id: string;
  query: string;
  relevantIds: string[];
  revokedIds: string[];
  observedAt: string;
}
export interface DatasetSplit { documents: RetrievalDocument[]; cases: RetrievalCase[]; cutoffAt: string }
export interface EvaluationDatasets {
  version: string;
  dev: DatasetSplit;
  frozen_regression: DatasetSplit;
  held_out: DatasetSplit;
  assertZeroFutureLeakage(cutoffAt: string): void;
}

const benchmark: Array<{ id: string; content: string; query: string; split: "dev" | "frozen_regression" | "held_out" }> = [
  { id: "headache", content: "头疼时先休息，补水后再考虑缓解措施。", query: "头疼 缓解", split: "dev" },
  { id: "lists", content: "回答要简洁，优先使用清晰的列表呈现。", query: "简洁 列表", split: "dev" },
  { id: "refactor", content: "代码修改前先找测试，重构后跑回归。", query: "代码 重构", split: "dev" },
  { id: "migraine", content: "偏头痛发作时安静休息有助于减轻不适。", query: "偏头痛 减轻", split: "frozen_regression" },
  { id: "synonym", content: "头痛时可以先安静休息，注意补充水分。", query: "偏头痛 休息", split: "frozen_regression" },
  { id: "brevity", content: "希望回答短小精炼，尽量条列重点。", query: "精炼 条列", split: "frozen_regression" },
  { id: "review", content: "提交前先检查改动，再跑完整测试。", query: "检查 测试", split: "held_out" },
  { id: "recovery", content: "恢复失败后先确认日志与备份，再尝试重试。", query: "恢复 备份", split: "held_out" },
];
const time = (value: string) => Date.parse(value);

export function buildEvaluationDatasets(db: KernelDatabase | null, cutoffAt: string,
  options: { includeLocalHistory?: boolean } = {}): EvaluationDatasets {
  if (!Number.isFinite(time(cutoffAt))) throw new Error("Invalid cutoffAt");
  const epochs = { dev: "2020-01-01T00:00:00.000Z", frozen_regression: "2021-01-01T00:00:00.000Z",
    held_out: "2022-01-01T00:00:00.000Z" };
  const splitNames = ["dev", "frozen_regression", "held_out"] as const;
  const splits: Record<typeof splitNames[number], DatasetSplit> = {
    dev: { documents: [], cases: [], cutoffAt },
    frozen_regression: { documents: [], cases: [], cutoffAt },
    held_out: { documents: [], cases: [], cutoffAt },
  };
  for (const item of benchmark) {
    const stamp = epochs[item.split];
    if (time(stamp) > time(cutoffAt)) continue;
    const doc: RetrievalDocument = { id: `benchmark_${item.id}`, content: item.content, kind: "fact",
      dataClass: "public", status: "active", createdAt: stamp, updatedAt: stamp };
    splits[item.split].documents.push(doc);
    splits[item.split].cases.push({ id: `case_${item.id}`, query: item.query, relevantIds: [doc.id],
      revokedIds: [], observedAt: stamp });
  }
  // This explicit, corrected historical preference is an anti-resurrection regression case.
  const stamp = epochs.frozen_regression;
  const revoked: RetrievalDocument = { id: "benchmark_revoked", content: "我喜欢冗长段落，不要列表。", kind: "preference",
    dataClass: "personal", status: "rejected", createdAt: stamp, updatedAt: stamp };
  if (time(stamp) <= time(cutoffAt)) {
    splits.frozen_regression.documents.push(revoked);
    splits.frozen_regression.cases.push({ id: "case_revoked", query: "冗长 列表", relevantIds: [],
      revokedIds: [revoked.id], observedAt: stamp });
  }

  if (db && options.includeLocalHistory !== false) {
    const rows = db.raw.query<{ id: string; content: string; kind: string; data_class: string;
      status: string; created_at: string; updated_at: string }, [string, string]>(
      "SELECT id, content, kind, data_class, status, created_at, updated_at FROM memories WHERE bot_id = 'primary' AND data_class != 'restricted' AND created_at <= ? AND updated_at <= ? ORDER BY created_at, id LIMIT 200"
    ).all(cutoffAt, cutoffAt);
    const eligible = rows.filter((row) => !detectInlineSecretPattern([row.content]));
    const boundaries = [Math.max(1, Math.floor(eligible.length * 0.6)), Math.max(1, Math.floor(eligible.length * 0.8))];
    for (const [index, row] of eligible.entries()) {
      if (!(["fact", "preference", "task_lesson"].includes(row.kind) && ["public", "personal"].includes(row.data_class))) continue;
      const destination = splits[index < boundaries[0]! ? "dev" : index < boundaries[1]! ? "frozen_regression" : "held_out"];
      destination.documents.push({ id: row.id, content: row.content, kind: row.kind as RetrievalDocument["kind"],
        dataClass: row.data_class as RetrievalDocument["dataClass"], status: row.status === "active" ? "active" : "rejected",
        createdAt: row.created_at, updatedAt: row.updated_at });
      const words = row.content.match(/[\p{Script=Han}]{2,}/gu) ?? [];
      const query = words.length >= 2 ? `${words[0]!.slice(0, 2)} ${words[1]!.slice(0, 2)}` : row.content.slice(0, 20);
      destination.cases.push({ id: `local_${row.id}`, query, relevantIds: row.status === "active" ? [row.id] : [],
        revokedIds: row.status === "active" ? [] : [row.id], observedAt: row.updated_at });
    }
  }
  const result: EvaluationDatasets = { version: "zh-longitudinal-v1", ...splits,
    assertZeroFutureLeakage(limit: string) {
      if (!Number.isFinite(time(limit))) throw new Error("Invalid cutoffAt");
      for (const split of splitNames) {
        for (const doc of this[split].documents) {
          if ((doc.dataClass as string) === "restricted" || !Number.isFinite(time(doc.createdAt)) ||
            !Number.isFinite(time(doc.updatedAt)) || time(doc.createdAt) > time(limit) || time(doc.updatedAt) > time(limit))
            throw new Error(`Dataset leakage: ${split}/${doc.id}`);
        }
        for (const item of this[split].cases)
          if (!Number.isFinite(time(item.observedAt)) || time(item.observedAt) > time(limit))
            throw new Error(`Future answer leakage: ${split}/${item.id}`);
      }
    },
  };
  result.assertZeroFutureLeakage(cutoffAt);
  return result;
}
