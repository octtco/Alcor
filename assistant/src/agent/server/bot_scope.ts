import { DEFAULT_BOT_ID, type RuntimeEvent } from "../../types.ts";
import type { ApiRouterDeps } from "./routes_core.ts";

export function resolveBotId(req: Request, url: URL, deps: ApiRouterDeps): string {
  const botId = url.searchParams.get("botId")?.trim() || req.headers.get("x-bot-id")?.trim() || DEFAULT_BOT_ID;
  return deps.db.assertActiveBot(botId).id;
}

export function eventBotId(event: RuntimeEvent, deps: ApiRouterDeps): string | null {
  const sessionBotId = (sessionId: string | null | undefined) =>
    (sessionId && deps.db.getSession(sessionId)?.botId) || DEFAULT_BOT_ID;
  if ("sessionId" in event) return sessionBotId(event.sessionId);
  switch (event.type) {
    case "bot.updated":
    case "persona.updated":
    case "system.status": return null;
    case "identity.updated": return event.botId ?? event.revision.botId;
    case "space.updated": return event.space.botId;
    case "moment.updated": return event.moment.botId;
    case "side_chat.updated": return sessionBotId(event.sideChat.sessionId);
    case "inbox.updated": return event.botId ?? sessionBotId(deps.toolGateway.ledger.getApproval(event.approvalId)?.sessionId);
    case "wake.completed": return event.botId ?? DEFAULT_BOT_ID;
    case "fastpath.routed": {
      if (event.event.targetWorkSessionId) return sessionBotId(event.event.targetWorkSessionId);
      const wake = event.event.wakeEventId && deps.db.raw.query<{ bot_id: string }, [string]>(
        "SELECT bot_id FROM wake_events WHERE id=?"
      ).get(event.event.wakeEventId);
      return (wake && wake.bot_id) || DEFAULT_BOT_ID;
    }
  }
}
