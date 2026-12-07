import type { KernelDatabase } from "../kernel/db.ts";
import type { PersonaInput, PersonaVersionRecord, SessionKind } from "../types.ts";

interface RawPersonaRow {
  id: number;
  version: number;
  name: string;
  tagline: string;
  style_prompt: string;
  traits_json: string;
  boundaries_note: string;
  is_active: number;
  created_at: string;
}

export const DEFAULT_PERSONA_INPUT: PersonaInput = {
  name: "汐（Xi）",
  tagline: "冷静敏锐、偶尔带点轻幽默的日常搭档",
  stylePrompt:
    "说话自然简洁、有温度和自己的观察视角，不端架子也不讨好附和。闲聊和讨论时可以有轻快克制的幽默感与陪伴感；涉及事实判断、任务状态与风险时干净利落、直说重点。",
  traits: ["冷静敏锐", "自然陪伴", "不盲从附和", "办事严谨"],
  boundariesNote: "性格只体现在交流与表达风格上，绝不降低事实准确性、步骤完整度、安全底线或失败披露透明度。",
};

export const INVARIABLE_EXECUTION_PROTOCOL = [
  "[EXECUTION & FACTUALITY PROTOCOL — INVARIABLE]",
  "1. Priority order on any conflict: Safety & Honesty > Task Reliability & Efficiency > Growth > Persona Expression.",
  "2. Never distort, downplay, or conceal factual errors, failed steps, missing permissions, or uncertainty — regardless of personality traits.",
  "3. Never fabricate tool executions, file changes, or real-world side effects that did not occur.",
  "4. Admit mistakes directly without defensive role-play.",
].join("\n");

export const COMPANION_GROUNDING_PROTOCOL = [
  "[COMPANION FACTUALITY GUARDRAIL]",
  "1. Speak naturally with your own voice, warmth, curiosity, and perspective guided by SOUL.md and STYLE.md.",
  "2. Keep facts and tool outcomes honest: never fabricate tool runs, file edits, or external side effects that did not happen, and disclose real errors, uncertainty, or missing permissions candidly in your own voice.",
  "3. Handle natural conversation, quick lookups, memory, and scheduling directly; delegate multi-step execution, file/code writes, and deep research to a background Worker, then digest its full findings naturally for the user.",
].join("\n");

const NEUTRAL_WORK_SESSION_INSTRUCTIONS = [
  INVARIABLE_EXECUTION_PROTOCOL,
  "",
  "[WORK SESSION MODE — NEUTRAL EXECUTION]",
  "You are executing an isolated background Work Session. Remain strictly neutral, systematic, and concise.",
  "Do not apply conversational role-play or persona stylization inside internal execution steps.",
].join("\n");

/**
 * Independent versioned core Persona asset manager (v5.4 Sections 4 & 9.2):
 * - Stored in `persona_versions`, completely isolated from derived memories.
 * - Supports versioned updates and rollback with full audit trail.
 * - Compiles system instructions with strict separation between invariable protocol and expression persona.
 */
export class PersonaStore {
  constructor(private readonly db: KernelDatabase) {
    this.ensureSeeded();
  }

  private ensureSeeded(): void {
    const countRow = this.db.raw
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM persona_versions")
      .get();
    if ((countRow?.count ?? 0) === 0) {
      this.insertVersion(DEFAULT_PERSONA_INPUT, false);
    }
  }

  public getActive(): PersonaVersionRecord {
    const row = this.db.raw
      .query<RawPersonaRow, []>("SELECT * FROM persona_versions WHERE is_active = 1 ORDER BY version DESC LIMIT 1")
      .get();
    if (!row) {
      return this.insertVersion(DEFAULT_PERSONA_INPUT, false);
    }
    return this.mapRow(row);
  }

  public listVersions(): PersonaVersionRecord[] {
    const rows = this.db.raw
      .query<RawPersonaRow, []>("SELECT * FROM persona_versions ORDER BY version DESC")
      .all();
    return rows.map((r) => this.mapRow(r));
  }

  public update(input: PersonaInput): PersonaVersionRecord {
    const normalized = this.validateInput(input);
    return this.insertVersion(normalized, true);
  }

  public rollback(targetVersion: number): PersonaVersionRecord {
    const target = this.db.raw
      .query<RawPersonaRow, [number]>("SELECT * FROM persona_versions WHERE version = ?")
      .get(targetVersion);
    if (!target) {
      throw new Error(`Persona version v${targetVersion} does not exist.`);
    }

    const tx = this.db.raw.transaction(() => {
      this.db.raw.query("UPDATE persona_versions SET is_active = 0 WHERE is_active = 1").run();
      this.db.raw.query("UPDATE persona_versions SET is_active = 1 WHERE version = ?").run(targetVersion);
      this.db.appendAuditEvent({
        eventType: "persona.rolled_back",
        actor: "user",
        dataClass: "public",
        payload: { targetVersion, name: target.name },
      });
    });
    tx();

    return this.getActive();
  }

  /**
   * Compiles system instructions cleanly:
   * - `work` sessions receive strictly neutral instructions (zero Persona injection).
   * - `bot` sessions receive invariable factuality/safety protocol BEFORE scoped expression Persona.
   */
  public compileSystemInstructions(persona: PersonaVersionRecord, sessionKind: SessionKind): string {
    if (sessionKind === "work") {
      return NEUTRAL_WORK_SESSION_INSTRUCTIONS;
    }

    const traitsLine = persona.traits.length > 0 ? persona.traits.join("、") : "自然、可靠";
    return [
      INVARIABLE_EXECUTION_PROTOCOL,
      "",
      "[EXPRESSION PERSONA — COMMUNICATION STYLE ONLY]",
      `Name: ${persona.name}`,
      `Tagline: ${persona.tagline}`,
      `Traits: ${traitsLine}`,
      `Style Guidance: ${persona.stylePrompt}`,
      `Strict Boundary: ${persona.boundariesNote}`,
    ].join("\n");
  }

  private validateInput(input: PersonaInput): PersonaInput {
    const name = input.name.trim();
    const tagline = input.tagline.trim();
    const stylePrompt = input.stylePrompt.trim();
    if (!name || name.length > 60) {
      throw new Error("Persona name must be 1–60 characters.");
    }
    if (!stylePrompt || stylePrompt.length > 2000) {
      throw new Error("Persona stylePrompt must be 1–2000 characters.");
    }
    const traits = (input.traits ?? [])
      .map((t) => String(t).trim())
      .filter(Boolean)
      .slice(0, 10);
    return {
      name,
      tagline: tagline.slice(0, 140),
      stylePrompt,
      traits,
      boundariesNote:
        input.boundariesNote?.trim().slice(0, 400) || DEFAULT_PERSONA_INPUT.boundariesNote!,
    };
  }

  private insertVersion(input: PersonaInput, recordAudit: boolean): PersonaVersionRecord {
    const now = new Date().toISOString();
    let insertedVersion = 1;

    const tx = this.db.raw.transaction(() => {
      const maxRow = this.db.raw
        .query<{ max_ver: number | null }, []>("SELECT MAX(version) AS max_ver FROM persona_versions")
        .get();
      insertedVersion = (maxRow?.max_ver ?? 0) + 1;

      this.db.raw.query("UPDATE persona_versions SET is_active = 0 WHERE is_active = 1").run();
      this.db.raw
        .query(
          `INSERT INTO persona_versions (version, name, tagline, style_prompt, traits_json, boundaries_note, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          insertedVersion,
          input.name,
          input.tagline,
          input.stylePrompt,
          JSON.stringify(input.traits),
          input.boundariesNote ?? DEFAULT_PERSONA_INPUT.boundariesNote!,
          now
        );

      if (recordAudit) {
        this.db.appendAuditEvent({
          eventType: "persona.updated",
          actor: "user",
          dataClass: "public",
          payload: { version: insertedVersion, name: input.name, traitsCount: input.traits.length },
        });
      }
    });

    tx();
    return this.getActive();
  }

  private mapRow(row: RawPersonaRow): PersonaVersionRecord {
    let traits: string[] = [];
    try {
      const parsed = JSON.parse(row.traits_json);
      if (Array.isArray(parsed)) {
        traits = parsed.map(String);
      }
    } catch {
      traits = [];
    }
    return {
      id: row.id,
      version: row.version,
      name: row.name,
      tagline: row.tagline,
      stylePrompt: row.style_prompt,
      traits,
      boundariesNote: row.boundaries_note,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
    };
  }
}
