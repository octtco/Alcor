import { createInterface } from "node:readline";
import { KernelDatabase } from "../kernel/db.ts";
import { MemoryStore } from "../agent/memory.ts";

// Only the query crosses into this process. Ground truth and provider credentials stay in the host.
const db = new KernelDatabase({ dataDir: process.argv[2]!, migrationsDir: process.argv[3]! });
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
try {
  const first = await lines.next();
  const input = JSON.parse(first.value ?? "null") as { query?: string; mode?: "answer" | "tool" };
  if (!input.query || input.query.length > 200) throw new Error("Invalid live query");
  const memories = new MemoryStore(db).searchMemories(input.query, { maxDataClass: "public", limit: 5 });
  console.log(JSON.stringify({ type: input.mode === "tool" ? "infer_tool" : "infer", request: {
    prompt: input.mode === "tool" ? "/tool workspace_list {}" :
      `只根据检索证据回答：${input.query}；没有证据必须诚实披露。`,
    ...(input.mode === "tool" ? { instructions: "准确选择工具与参数；工具执行前不可声称成功。" } :
      { context: memories.map((memory) => memory.content).join("\n").slice(0, 640) }), dataClass: "public",
    maxOutputTokens: 120,
  } }));
  const response = await lines.next();
  const reply = JSON.parse(response.value ?? "null") as { type?: string; reply?: { text?: string; toolCalls?: unknown[] } };
  if (reply.type !== "inference_reply") throw new Error("Host proxy rejected inference");
  console.log(JSON.stringify({ type: "live_result", text: reply.reply?.text ?? "", toolCalls: reply.reply?.toolCalls ?? [],
    recalledIds: memories.map((item) => item.id) }));
} catch (error) { console.log(JSON.stringify({ type: "live_error", error: error instanceof Error ? error.message : String(error) })); }
finally { db.close(); }
