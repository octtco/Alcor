import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bootstrapAssistant, loadConfig, type BootstrappedAssistant } from "../src/main.ts";
import type { RunningAssistantServer } from "../src/agent/server/server.ts";
import {
  buildCandidateModelUrls,
  discoverModelsFromEndpoint,
  ModelDiscoveryError,
  parseDiscoveredModelsPayload,
  validateDiscoveryBaseUrl,
} from "../src/agent/providers/model_discovery.ts";
import { LocalFileSecretStore } from "../src/kernel/cred_broker.ts";

const tempDirs: string[] = [];
const runningApps: Array<BootstrappedAssistant<RunningAssistantServer | null>> = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (runningApps.length) runningApps.pop()?.shutdown();
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Model Discovery (unit & security)", () => {
  test("validates base URLs and blocks unsafe schemes, credentials, queries, and metadata hosts", () => {
    expect(validateDiscoveryBaseUrl("https://api.example.com/v1/").normalizedBase).toBe("https://api.example.com/v1");
    expect(validateDiscoveryBaseUrl("http://127.0.0.1:11434/v1").isLoopback).toBe(true);
    expect(validateDiscoveryBaseUrl("http://localhost:8317").isLoopback).toBe(true);

    expect(() => validateDiscoveryBaseUrl("http://api.example.com/v1")).toThrow(ModelDiscoveryError);
    expect(() => validateDiscoveryBaseUrl("https://user:pass@api.example.com/v1")).toThrow(ModelDiscoveryError);
    expect(() => validateDiscoveryBaseUrl("https://api.example.com/v1?api_key=123")).toThrow(ModelDiscoveryError);
    expect(() => validateDiscoveryBaseUrl("https://169.254.169.254/latest")).toThrow(ModelDiscoveryError);
    expect(() => validateDiscoveryBaseUrl("https://metadata.google.internal/v1")).toThrow(ModelDiscoveryError);
  });

  test("builds smart candidate /models URLs across protocol & path variants", () => {
    const u1 = validateDiscoveryBaseUrl("https://relay.example.com");
    expect(buildCandidateModelUrls(u1.normalizedBase, u1.parsed, "chat_completions")).toEqual([
      "https://relay.example.com/models",
      "https://relay.example.com/v1/models",
    ]);
    expect(buildCandidateModelUrls(u1.normalizedBase, u1.parsed, "anthropic")).toEqual([
      "https://relay.example.com/v1/models",
      "https://relay.example.com/models",
    ]);

    const u2 = validateDiscoveryBaseUrl("https://relay.example.com/v1");
    expect(buildCandidateModelUrls(u2.normalizedBase, u2.parsed, "anthropic")).toEqual([
      "https://relay.example.com/v1/models",
    ]);
    expect(buildCandidateModelUrls(u2.normalizedBase, u2.parsed, "openai_responses")).toEqual([
      "https://relay.example.com/v1/models",
    ]);

    const u3 = validateDiscoveryBaseUrl("https://relay.example.com/v1/chat/completions");
    expect(buildCandidateModelUrls(u3.normalizedBase, u3.parsed, "chat_completions")).toEqual([
      "https://relay.example.com/v1/models",
    ]);

    const u4 = validateDiscoveryBaseUrl("https://relay.example.com/custom/models");
    expect(buildCandidateModelUrls(u4.normalizedBase, u4.parsed, "chat_completions")).toEqual([
      "https://relay.example.com/custom/models",
    ]);
  });

  test("parses OpenAI, Anthropic, and Gemini native model payloads with dedupe & reasoning capabilities", () => {
    const openai = parseDiscoveredModelsPayload({
      object: "list",
      data: [
        { id: "gpt-5", owned_by: "openai", created: 1740000000 },
        { id: "gpt-4.1", owned_by: "openai", created: 1735000000 },
        { id: "gpt-5", owned_by: "openai" },
      ],
    }, { protocol: "openai_responses", vendor: "openai" });
    expect(openai?.map((m) => m.id)).toEqual(["gpt-4.1", "gpt-5"]);
    expect(openai?.[0]?.reasoningCapability?.mode).toBe("none");
    expect(openai?.[1]?.reasoningCapability?.supported).toContain("xhigh");

    const anthropic = parseDiscoveredModelsPayload({
      data: [
        { id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6", created_at: "2026-02-01T00:00:00Z" },
      ],
    }, { protocol: "anthropic" });
    expect(anthropic?.[0]?.displayName).toBe("Claude Sonnet 4.6");
    expect(anthropic?.[0]?.createdAt).toBe(Math.floor(Date.parse("2026-02-01T00:00:00Z") / 1000));

    const gemini = parseDiscoveredModelsPayload({
      models: [
        { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" },
        { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash" },
      ],
    }, { protocol: "chat_completions", vendor: "gemini" });
    expect(gemini?.map((m) => m.id)).toEqual(["gemini-2.5-flash", "gemini-2.5-pro"]);
    expect(gemini?.[1]?.displayName).toBe("Gemini 2.5 Pro");
  });

  test("falls back from /models 404 to /v1/models and supports Anthropic custom relay Bearer fallback", async () => {
    const requested: Array<{ url: string; auth: string | null; xApiKey: string | null }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      requested.push({ url, auth: headers.get("authorization"), xApiKey: headers.get("x-api-key") });

      if (url === "https://relay.example.com/models") {
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
      }
      if (url === "https://relay.example.com/v1/models") {
        if (headers.get("x-api-key")) {
          return new Response(JSON.stringify({ error: { message: "use bearer" } }), { status: 401 });
        }
        if (headers.get("authorization") === "Bearer sk-relay-test-9999999999") {
          return new Response(JSON.stringify({
            data: [{ id: "claude-sonnet-4-6" }, { id: "gpt-5" }],
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const openaiRes = await discoverModelsFromEndpoint(
      { protocol: "chat_completions", vendor: "custom_relay", baseUrl: "https://relay.example.com", apiKey: "sk-relay-test-9999999999" },
      { resolveSavedSecret: () => null, isOriginTrustedForSecret: () => false, fetchImpl: mockFetch },
    );
    expect(openaiRes.endpoint).toBe("https://relay.example.com/v1/models");
    expect(openaiRes.models.map((m) => m.id)).toEqual(["claude-sonnet-4-6", "gpt-5"]);

    requested.length = 0;
    const anthropicRes = await discoverModelsFromEndpoint(
      { protocol: "anthropic", baseUrl: "https://relay.example.com", apiKey: "sk-relay-test-9999999999" },
      { resolveSavedSecret: () => null, isOriginTrustedForSecret: () => false, fetchImpl: mockFetch },
    );
    expect(anthropicRes.endpoint).toBe("https://relay.example.com/v1/models");
    expect(requested.length).toBe(2);
    expect(requested[0]?.xApiKey).toBe("sk-relay-test-9999999999");
    expect(requested[1]?.auth).toBe("Bearer sk-relay-test-9999999999");
  });

  test("blocks sending saved official API keys to unconfigured custom origins without hitting network", async () => {
    let called = false;
    const mockFetch = (async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      discoverModelsFromEndpoint(
        { protocol: "openai_responses", baseUrl: "https://untrusted.example.com/v1", secretName: "OPENAI_API_KEY" },
        {
          resolveSavedSecret: (k) => (k === "OPENAI_API_KEY" ? "sk-secret-openai-value-123456" : null),
          isOriginTrustedForSecret: () => false,
          fetchImpl: mockFetch,
        },
      ),
    ).rejects.toThrow(/Cannot send saved OPENAI_API_KEY/);
    expect(called).toBe(false);
  });

  test("blocks cross-origin redirect and redacts echoed inline API keys in upstream errors", async () => {
    const inlineSecret = "sk-transient-super-secret-token-abcdef";
    const redirectFetch = (async () =>
      new Response(null, { status: 302, headers: { Location: "https://other-host.example.com/v1/models" } })
    ) as unknown as typeof fetch;

    await expect(
      discoverModelsFromEndpoint(
        { protocol: "chat_completions", baseUrl: "https://relay.example.com/v1", apiKey: inlineSecret },
        { resolveSavedSecret: () => null, isOriginTrustedForSecret: () => false, fetchImpl: redirectFetch },
      ),
    ).rejects.toThrow(/redirected to another host/);

    const echoFetch = (async () =>
      new Response(JSON.stringify({ error: { message: `Invalid key ${inlineSecret} for tenant` } }), { status: 401 })
    ) as unknown as typeof fetch;

    try {
      await discoverModelsFromEndpoint(
        { protocol: "chat_completions", baseUrl: "https://relay.example.com/v1", apiKey: inlineSecret },
        { resolveSavedSecret: () => null, isOriginTrustedForSecret: () => false, fetchImpl: echoFetch },
      );
      expect.unreachable("Expected ModelDiscoveryError");
    } catch (err) {
      expect(err).toBeInstanceOf(ModelDiscoveryError);
      expect((err as ModelDiscoveryError).status).toBe(502);
      expect((err as Error).message).not.toContain(inlineSecret);
      expect((err as Error).message).toContain("[REDACTED");
    }
  });

  test("allows keyless discovery on loopback endpoints (e.g. Ollama / local relay)", async () => {
    let receivedAuth: string | null = "unset";
    const localFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      receivedAuth = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify({ data: [{ id: "llama3.2:latest" }, { id: "qwen2.5-coder:14b" }] }), { status: 200 });
    }) as typeof fetch;

    const res = await discoverModelsFromEndpoint(
      { protocol: "chat_completions", baseUrl: "http://127.0.0.1:11434/v1" },
      { resolveSavedSecret: () => null, isOriginTrustedForSecret: () => false, fetchImpl: localFetch },
    );
    expect(receivedAuth).toBeNull();
    expect(res.models.map((m) => m.id)).toEqual(["llama3.2:latest", "qwen2.5-coder:14b"]);
  });
});

describe("POST /api/settings/models/discover HTTP E2E", () => {
  test("discovers models via saved Keychain secret and via transient unsaved apiKey without persisting it", async () => {
    const dataDir = makeTempDir("pa-model-discover-");
    const secretStore = new LocalFileSecretStore(dataDir);
    secretStore.set("OPENAI_API_KEY", "sk-saved-openai-key-1234567890");

    const seenHeaders: Array<{ url: string; auth: string | null }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenHeaders.push({ url, auth: new Headers(init?.headers).get("authorization") });
      if (url === "https://api.openai.com/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "gpt-5" }, { id: "gpt-4.1-mini" }] }), { status: 200 });
      }
      if (url === "https://custom.relay.test/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "deepseek-r1" }, { id: "claude-opus-4-6" }] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const cfg = loadConfig(["--data-dir", dataDir, "--port", "0", "--provider", "mock"], {
      ASSISTANT_API_TOKEN: "test-token",
    });
    const app = bootstrapAssistant(cfg, {
      secretStore,
      fetchImpl: mockFetch,
      disableBackgroundTimers: true,
    });
    runningApps.push(app);
    const base = app.server!.url;
    const headers = { Authorization: "Bearer test-token", "Content-Type": "application/json" };

    // 1) Official OpenAI using saved OPENAI_API_KEY
    const r1 = await fetch(`${base}/api/settings/models/discover`, {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: "openai_responses", vendor: "openai" }),
    });
    expect(r1.status).toBe(200);
    const j1 = await r1.json() as { endpoint: string; models: Array<{ id: string }> };
    expect(j1.endpoint).toBe("https://api.openai.com/v1/models");
    expect(j1.models.map((m) => m.id)).toEqual(["gpt-4.1-mini", "gpt-5"]);
    expect(seenHeaders[0]?.auth).toBe("Bearer sk-saved-openai-key-1234567890");

    // 2) Custom URL with unsaved inline apiKey (must NOT persist into CUSTOM_RELAY_API_KEY)
    const r2 = await fetch(`${base}/api/settings/models/discover`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        protocol: "chat_completions",
        vendor: "custom_relay",
        baseUrl: "https://custom.relay.test/v1",
        apiKey: "sk-inline-temp-key-99999999",
      }),
    });
    expect(r2.status).toBe(200);
    const j2 = await r2.json() as { endpoint: string; models: Array<{ id: string }> };
    expect(j2.models.map((m) => m.id)).toEqual(["claude-opus-4-6", "deepseek-r1"]);
    expect(secretStore.get("CUSTOM_RELAY_API_KEY")).toBeNull();

    // 3) Invalid baseUrl returns 400
    const r3 = await fetch(`${base}/api/settings/models/discover`, {
      method: "POST",
      headers,
      body: JSON.stringify({ protocol: "chat_completions", baseUrl: "http://remote.insecure.test/v1", apiKey: "sk-x" }),
    });
    expect(r3.status).toBe(400);
  });
});
