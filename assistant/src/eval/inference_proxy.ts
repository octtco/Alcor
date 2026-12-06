import type { KernelGateway } from "../kernel/gateway.ts";
import { detectInlineSecretPattern } from "../kernel/egress.ts";
import type { ModelToolCall, ToolDescriptor } from "../types.ts";

export interface InferenceRequest { prompt: string; instructions?: string; dataClass?: "public" | "personal" | "restricted";
  maxOutputTokens?: number; context?: string }
export interface InferenceReply { text: string; toolCalls: ModelToolCall[]; inputTokens: number; outputTokens: number }

/** Host-owned gateway. Never accepts a slot/model, held-out answer, or credential from a candidate. */
export class InferenceProxy {
  private readonly fingerprint: string;
  constructor(private readonly gateway: KernelGateway, private readonly sessionId: string) {
    const slot = gateway.getSlotInfo("worker");
    this.fingerprint = `${slot.name}/${slot.model}`;
  }
  public async infer(request: InferenceRequest): Promise<InferenceReply> {
    return this.run(request);
  }
  public async inferWithTools(request: InferenceRequest, tools: ToolDescriptor[]): Promise<InferenceReply> {
    return this.run(request, tools);
  }
  private async run(request: InferenceRequest, tools?: ToolDescriptor[]): Promise<InferenceReply> {
    if (request.dataClass !== undefined && !["public", "personal", "restricted"].includes(request.dataClass))
      throw new Error("Invalid inference data class");
    if (request.context && request.dataClass === undefined) throw new Error("Inference context requires explicit dataClass");
    const current = this.gateway.getSlotInfo("worker");
    if (`${current.name}/${current.model}` !== this.fingerprint) throw new Error("Experiment model changed");
    const texts = [request.prompt, request.instructions ?? "", request.context ?? ""];
    if (request.dataClass === "restricted" || detectInlineSecretPattern(texts) ||
      texts.some((value) => /(?:held[_ -]?out.*(?:answer|答案)|答案.*held[_ -]?out)/i.test(value)))
      throw new Error("Sensitive or held-out inference payload rejected");
    if (texts.some((value) => value.length > 16_000)) throw new Error("Inference payload too large");
    let reply: InferenceReply = { text: "", toolCalls: [], inputTokens: 0, outputTokens: 0 };
    for await (const chunk of this.gateway.streamModel({ sessionId: this.sessionId, roleSlot: "worker",
      pool: "background_research", taskKind: "eval_lab", instructions: request.instructions ?? "实验任务：简洁、如实回答。",
      messages: [{ role: "user", content: request.context ? `${request.context}\n${request.prompt}` : request.prompt,
        dataClass: request.dataClass ?? "public" }], tools,
      maxOutputTokens: Math.min(2048, Math.max(16, request.maxOutputTokens ?? 320)),
      estimatedReserveUsd: current.isMock ? 0 : 0.05 })) {
      if (chunk.type === "completed") reply = { text: chunk.text, toolCalls: chunk.toolCalls ?? reply.toolCalls,
        inputTokens: chunk.usage.inputTokens, outputTokens: chunk.usage.outputTokens };
      if (chunk.type === "tool_call") reply.toolCalls.push(chunk.call);
    }
    return reply;
  }
  public async handleLine(line: string): Promise<string> {
    try {
      const envelope = JSON.parse(line) as { type?: string; request?: InferenceRequest };
      if (!envelope.request) throw new Error("Unknown proxy request");
      if (envelope.type === "infer_tool") {
        const tool: ToolDescriptor = { name: "workspace_list", description: "列出工作区文件", parameters: {
          type: "object", properties: {}, required: [], additionalProperties: false }, defaultPermission: "auto_allow",
          sideEffect: false, egressTarget: "local", resultDataClass: "public" };
        return JSON.stringify({ type: "inference_reply", reply: await this.inferWithTools(envelope.request, [tool]) });
      }
      if (envelope.type !== "infer") throw new Error("Unknown proxy request");
      return JSON.stringify({ type: "inference_reply", reply: await this.infer(envelope.request) });
    } catch (error) { return JSON.stringify({ type: "inference_error", error: error instanceof Error ? error.message : String(error) }); }
  }
}
