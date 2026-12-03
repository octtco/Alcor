import { createInterface } from "node:readline";
import { KernelDatabase } from "../kernel/db.ts";
import { MemoryStore } from "../agent/memory.ts";

// Trusted protocol shell; only the imported agent implementation is replaceable.
const db = new KernelDatabase({ dataDir: process.argv[2]!, migrationsDir: process.argv[3]! });
const memory = new MemoryStore(db);
for await (const line of createInterface({ input: process.stdin })) {
  try {
    const message = JSON.parse(line) as { type: string; id: string; query: string; maxDataClass?: "public" | "personal" };
    if (message.type !== "query" || typeof message.query !== "string" || message.query.length > 200) throw new Error("Invalid query");
    const start = performance.now();
    const results = memory.searchMemories(message.query, { limit: 5, maxDataClass: message.maxDataClass ?? "personal" });
    console.log(JSON.stringify({ id: message.id, ids: results.map((item) => item.id),
      contextTokens: Math.ceil(results.map((item) => item.content).join("\n").length / 2),
      latencyMs: performance.now() - start }));
  } catch { console.log(JSON.stringify({ error: "query_failed" })); }
}
db.close();
