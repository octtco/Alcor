import crypto from "node:crypto";
import type { PermissionMode, ToolDescriptor, ToolJsonSchema, ToolSchemaProperty } from "../types.ts";
import type { KernelDatabase } from "./db.ts";

export interface PermissionRuleRecord {
  toolName: string;
  mode: PermissionMode;
  scope: Record<string, unknown>;
  enabled: boolean;
  updatedAt: string;
}

export interface SchemaValidationResult {
  ok: boolean;
  errors: string[];
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 hash binding single-use approvals to exact tool name and arguments.
 */
export function computeApprovalBindingHash(toolName: string, args: Record<string, unknown>): string {
  const canonical = JSON.stringify(canonicalize({ toolName, args }));
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function validateProperty(key: string, value: unknown, schema: ToolSchemaProperty, errors: string[]): void {
  if (schema.type === "string") {
    if (typeof value !== "string") {
      errors.push(`'${key}' must be a string.`);
      return;
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`'${key}' must be at least ${schema.minLength} characters.`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`'${key}' must be at most ${schema.maxLength} characters.`);
    }
  } else if (schema.type === "number" || schema.type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push(`'${key}' must be a number.`);
      return;
    }
    if (schema.type === "integer" && !Number.isInteger(value)) {
      errors.push(`'${key}' must be an integer.`);
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`'${key}' must be >= ${schema.minimum}.`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`'${key}' must be <= ${schema.maximum}.`);
    }
  } else if (schema.type === "boolean") {
    if (typeof value !== "boolean") {
      errors.push(`'${key}' must be a boolean.`);
      return;
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) {
      errors.push(`'${key}' must be an array.`);
      return;
    }
    if (schema.items) {
      value.forEach((item, idx) => validateProperty(`${key}[${idx}]`, item, schema.items!, errors));
    }
  } else if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      errors.push(`'${key}' must be an object.`);
      return;
    }
    if (schema.properties) {
      const nested = validateToolArgs({ type: "object", properties: schema.properties,
        required: schema.required, additionalProperties: schema.additionalProperties }, value);
      errors.push(...nested.errors.map((error) => `'${key}': ${error}`));
    }
  }

  if (schema.enum && !schema.enum.includes(value as string | number | boolean)) {
    errors.push(`'${key}' must be one of: ${schema.enum.join(", ")}.`);
  }
}

/**
 * Deterministic Kernel-side argument schema validator (v5.4 Section 9.1):
 * rejects missing required parameters, wrong types, out-of-range values, and unknown extra fields.
 */
export function validateToolArgs(schema: ToolJsonSchema, rawArgs: unknown): SchemaValidationResult {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return { ok: false, errors: ["Tool arguments must be a JSON object."] };
  }
  const args = rawArgs as Record<string, unknown>;
  const errors: string[] = [];

  for (const reqKey of schema.required ?? []) {
    if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === "") {
      errors.push(`Missing required parameter '${reqKey}'.`);
    }
  }

  for (const [key, val] of Object.entries(args)) {
    if (val === undefined) continue;
    const propSchema = schema.properties[key];
    if (!propSchema) {
      if (schema.additionalProperties === false) {
        errors.push(`Unexpected parameter '${key}'.`);
      }
      continue;
    }
    validateProperty(key, val, propSchema, errors);
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Four-tier permission policy store backed by `permission_rules` table.
 * Enforces immutable safety floors (e.g. `forbidAutoAllow` tools such as `host_command` can never be auto-allowed,
 * and model/memory/persona code NEVER calls `setRule` — only explicit user/admin actions).
 */
export class PermissionPolicyStore {
  constructor(private readonly db: KernelDatabase) {}

  public getRule(toolName: string): PermissionRuleRecord | null {
    const row = this.db.raw
      .query<{ tool_name: string; mode: PermissionMode; scope_json: string; enabled: number; updated_at: string }, [string]>(
        "SELECT tool_name, mode, scope_json, enabled, updated_at FROM permission_rules WHERE tool_name = ?"
      )
      .get(toolName);
    if (!row) return null;
    let scope: Record<string, unknown> = {};
    try {
      scope = JSON.parse(row.scope_json) as Record<string, unknown>;
    } catch {
      scope = {};
    }
    return {
      toolName: row.tool_name,
      mode: row.mode,
      scope,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
    };
  }

  public listRules(): PermissionRuleRecord[] {
    const rows = this.db.raw
      .query<{ tool_name: string; mode: PermissionMode; scope_json: string; enabled: number; updated_at: string }, []>(
        "SELECT tool_name, mode, scope_json, enabled, updated_at FROM permission_rules ORDER BY tool_name ASC"
      )
      .all();
    return rows.map((r) => {
      let scope: Record<string, unknown> = {};
      try {
        scope = JSON.parse(r.scope_json) as Record<string, unknown>;
      } catch {
        scope = {};
      }
      return {
        toolName: r.tool_name,
        mode: r.mode,
        scope,
        enabled: r.enabled === 1,
        updatedAt: r.updated_at,
      };
    });
  }

  public setRule(
    descriptor: ToolDescriptor,
    params: { mode: PermissionMode; enabled: boolean; scope?: Record<string, unknown> }
  ): PermissionRuleRecord {
    if (descriptor.forbidAutoAllow && (params.mode === "auto_allow" || params.mode === "scoped")) {
      throw new Error(`Tool '${descriptor.name}' forbids auto_allow/scoped mode for safety.`);
    }
    const now = new Date().toISOString();
    const scope = params.scope ?? {};
    this.db.raw
      .query(
        `INSERT INTO permission_rules (tool_name, mode, scope_json, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(tool_name) DO UPDATE SET
           mode = excluded.mode,
           scope_json = excluded.scope_json,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`
      )
      .run(descriptor.name, params.mode, JSON.stringify(scope), params.enabled ? 1 : 0, now);

    this.db.appendAuditEvent({
      eventType: "policy.rule_updated",
      actor: "user",
      dataClass: "public",
      payload: { toolName: descriptor.name, mode: params.mode, enabled: params.enabled },
    });

    return this.getRule(descriptor.name)!;
  }

  public resolveEffectivePermission(descriptor: ToolDescriptor): {
    enabled: boolean;
    mode: PermissionMode;
    scope: Record<string, unknown>;
  } {
    const stored = this.getRule(descriptor.name);
    if (!stored) {
      return {
        enabled: !descriptor.disabledByDefault,
        mode: descriptor.disabledByDefault ? "deny" : descriptor.defaultPermission,
        scope: {},
      };
    }

    if (!stored.enabled) {
      return { enabled: false, mode: "deny", scope: stored.scope };
    }

    const mode: PermissionMode =
      descriptor.forbidAutoAllow && (stored.mode === "auto_allow" || stored.mode === "scoped")
        ? "single_approval"
        : stored.mode;

    return { enabled: true, mode, scope: stored.scope };
  }
}
