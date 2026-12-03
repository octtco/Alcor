import { bootstrapAssistant } from "../main.ts";
import { loadConfig } from "../config.ts";
import type { SuiteName } from "./suites.ts";

const app = bootstrapAssistant(loadConfig(process.argv.slice(2)), { disableBackgroundTimers: true });
try {
  const args = process.argv.slice(2);
  const result = args.includes("--memory") ? await app.labRunner.runMemoryRetrievalSelfEvolution() :
    args.includes("--overview") ? await app.labRunner.overview() :
      await app.ablationSuites.run(args.filter((value) => !value.startsWith("--")) as SuiteName[]);
  console.log(JSON.stringify(result, null, 2));
} finally { app.shutdown(); }
