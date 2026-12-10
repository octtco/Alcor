import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const LABEL = "local.personal-agent.assistant";
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
export class LaunchdManager {
  readonly plistPath: string;
  constructor(private readonly executable: string, private readonly mainScript: string,
    private readonly dataDir: string, homeDir = os.homedir()) {
    this.plistPath = path.join(homeDir, "Library", "LaunchAgents", `${LABEL}.plist`);
  }
  previewPlist(): string {
    const args = [this.executable, this.mainScript, "--data-dir", this.dataDir];
    return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${LABEL}</string>\n<key>ProgramArguments</key><array>${args.map((arg) => `<string>${escapeXml(arg)}</string>`).join("")}</array>\n<key>RunAtLoad</key><true/>\n<key>KeepAlive</key><true/>\n<key>WorkingDirectory</key><string>${escapeXml(path.dirname(this.mainScript))}</string>\n</dict></plist>\n`;
  }
  validatePlist(content: string): boolean {
    return content === this.previewPlist() && content.includes(`<string>${LABEL}</string>`);
  }
  status() {
    const installed = fs.existsSync(this.plistPath);
    const valid = installed && this.validatePlist(fs.readFileSync(this.plistPath, "utf8"));
    const loaded = process.platform === "darwin" && spawnSync("launchctl", ["print", `gui/${process.getuid?.()}/${LABEL}`],
      { stdio: "ignore", timeout: 3000 }).status === 0;
    return { installed, valid, loaded, plistPath: this.plistPath };
  }
  install() {
    if (process.platform !== "darwin") throw new Error("launchd is macOS-only.");
    if (!fs.existsSync(this.executable) || !fs.existsSync(this.mainScript)) throw new Error("Executable or script missing.");
    if (fs.existsSync(this.plistPath) && !this.validatePlist(fs.readFileSync(this.plistPath, "utf8")))
      throw new Error("Existing plist differs; refusing overwrite.");
    fs.mkdirSync(path.dirname(this.plistPath), { recursive: true });
    fs.writeFileSync(this.plistPath, this.previewPlist(), { mode: 0o600 });
    const uid = process.getuid?.();
    if (uid === undefined) throw new Error("UID unavailable on this platform.");
    const res = spawnSync("launchctl", ["bootstrap", `gui/${uid}`, this.plistPath], { encoding: "utf8" });
    if (res.status !== 0 && !/already bootstrapped/i.test(res.stderr ?? "")) throw new Error(`launchctl bootstrap: ${res.stderr}`);
    return this.status();
  }
  uninstall() {
    if (process.platform !== "darwin") throw new Error("launchd is macOS-only.");
    if (fs.existsSync(this.plistPath)) {
      if (!this.validatePlist(fs.readFileSync(this.plistPath, "utf8"))) throw new Error("Unrecognized plist; refusing removal.");
      const uid = process.getuid?.();
      if (uid === undefined) throw new Error("UID unavailable on this platform.");
      const result = spawnSync("launchctl", ["bootout", `gui/${uid}`, this.plistPath], { encoding: "utf8" });
      if (result.status !== 0 && this.status().loaded) throw new Error(`launchctl bootout: ${result.stderr}`);
      fs.unlinkSync(this.plistPath);
    }
    return this.status();
  }
}
