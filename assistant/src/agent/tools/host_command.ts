import path from "node:path";
import type { ToolHandler } from "../../kernel/tool_gateway.ts";

const MAX_OUTPUT_CHARS = 16_000;
const MAX_TIMEOUT_MS = 30_000;

/**
 * Optional `host_command` tool (v5.4 Section 9.3):
 * - DISABLED by default (`disabledByDefault: true`).
 * - NEVER allows `auto_allow` or `scoped` (`forbidAutoAllow: true`).
 * - Carries explicit non-sandbox disclaimer & binds single-use approval to exact command, args, and cwd.
 */
export function createHostCommandTool(defaultCwd: string): ToolHandler {
  return {
    descriptor: {
      name: "host_command",
      description: "在宿主机直接执行指定命令（默认关闭；启用后每次执行均须在待处理 Inbox 逐次绑定完整参数审批）。",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", minLength: 1, maxLength: 160, description: "可执行文件名（不经 shell 拼接）" },
          args: {
            type: "array",
            items: { type: "string", maxLength: 1000 },
            description: "完整参数数组",
          },
          cwd: { type: "string", maxLength: 300, description: "显式工作目录绝对路径" },
          timeoutMs: { type: "integer", minimum: 500, maximum: MAX_TIMEOUT_MS },
        },
        required: ["command", "args", "cwd"],
        additionalProperties: false,
      },
      defaultPermission: "single_approval",
      sideEffect: true,
      egressTarget: "local",
      resultDataClass: "restricted",
      disabledByDefault: true,
      forbidAutoAllow: true,
      nonSandboxWarning:
        "非沙箱宿主机执行警告：该命令直接运行于当前 macOS 用户权限下，TypeScript 权限网关无法限制其子进程行为；审批严格绑定本次命令、全部参数与工作目录。",
    },
    async execute(args) {
      const command = String(args.command);
      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      const cwd = typeof args.cwd === "string" && args.cwd.trim() ? path.resolve(args.cwd) : defaultCwd;
      const timeoutMs = Math.min(
        MAX_TIMEOUT_MS,
        Math.max(500, typeof args.timeoutMs === "number" ? args.timeoutMs : 10_000)
      );

      const proc = Bun.spawnSync([command, ...argv], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        timeout: timeoutMs,
      });

      const stdout = new TextDecoder().decode(proc.stdout).slice(0, MAX_OUTPUT_CHARS);
      const stderr = new TextDecoder().decode(proc.stderr).slice(0, MAX_OUTPUT_CHARS);

      return {
        output: {
          command,
          args: argv,
          cwd,
          exitCode: proc.exitCode,
          stdout,
          stderr,
        },
        dataClass: "restricted",
      };
    },
  };
}
