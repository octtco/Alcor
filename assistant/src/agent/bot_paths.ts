import fs from "node:fs";
import path from "node:path";
import { validateBotId, type KernelDatabase } from "../kernel/db.ts";
import { DEFAULT_BOT_ID } from "../types.ts";

export function ensureDirectory(directory: string): string {
  try { fs.mkdirSync(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Unsafe bot directory: ${path.basename(directory)}`);
  return directory;
}

export function botDirectory(db: KernelDatabase, botId: string, asset: "identity" | "skills"): string {
  validateBotId(botId);
  if (botId === DEFAULT_BOT_ID) return ensureDirectory(path.join(db.dataDir, asset));
  db.assertActiveBot(botId);
  const bots = ensureDirectory(path.join(db.dataDir, "bots"));
  const bot = ensureDirectory(path.join(bots, botId));
  return ensureDirectory(path.join(bot, asset));
}
