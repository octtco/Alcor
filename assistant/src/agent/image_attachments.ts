import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MessageImageAttachment, SupportedImageMime, WireImagePart } from "../types.ts";

export const MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024;

const IMAGE_DIR = "inbox_images";
const EXTENSIONS: Record<SupportedImageMime, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
};
const SIGNATURES = [
  ["image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff])],
  ["image/gif", Buffer.from("GIF87a")],
  ["image/gif", Buffer.from("GIF89a")],
] as const;

export function detectImageMime(bytes: Uint8Array): SupportedImageMime | null {
  for (const [mimeType, signature] of SIGNATURES) {
    if (signature.every((byte, index) => byte === bytes[index])) return mimeType;
  }
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF" &&
    Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

function imageDirectory(workspaceDir: string, create = false): string {
  const root = path.join(fs.realpathSync(workspaceDir), IMAGE_DIR);
  if (create) {
    try { fs.mkdirSync(root, { mode: 0o700 }); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; }
  }
  if (!fs.lstatSync(root).isDirectory() || fs.realpathSync(root) !== root)
    throw new Error("Unsafe workspace image directory.");
  return root;
}

export function saveUploadedImage(
  workspaceDir: string, input: { filename: string; dataBase64: string },
): MessageImageAttachment {
  const encoded = input.dataBase64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, "").trim();
  if (!encoded || encoded.length > 4 * Math.ceil(MAX_IMAGE_UPLOAD_BYTES / 3))
    throw new Error("Image upload must be between 1 byte and 8 MB.");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Invalid image base64.");
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_UPLOAD_BYTES)
    throw new Error("Image upload must be between 1 byte and 8 MB.");
  const canonical = bytes.toString("base64");
  if (encoded !== canonical && encoded !== canonical.replace(/=+$/, "")) throw new Error("Invalid image base64.");
  const mimeType = detectImageMime(bytes);
  if (!mimeType) throw new Error("Unsupported image signature.");
  const stem = path.parse(path.posix.basename(input.filename.replaceAll("\\", "/"))).name
    .replace(/[^\p{L}\p{N}._-]/gu, "").replace(/\.{2,}/g, ".").replace(/^\.+/, "");
  const safeName = Array.from(stem).slice(0, 60).reduce((name, char) =>
    Buffer.byteLength(name + char) <= 180 ? name + char : name, "") || "image";
  const basename = safeName + "." + EXTENSIONS[mimeType];
  const filename = Date.now() + "-" + randomUUID().slice(0, 8) + "-" + basename;
  fs.writeFileSync(path.join(imageDirectory(workspaceDir, true), filename), bytes, { flag: "wx", mode: 0o600 });
  return { workspacePath: IMAGE_DIR + "/" + filename, basename, mimeType, sizeBytes: bytes.length };
}

export function readWorkspaceImage(workspaceDir: string, workspacePath: string, withBytes: boolean) {
  if (!workspacePath.startsWith(IMAGE_DIR + "/") || /\.\.|[\\\0]/.test(workspacePath))
    throw new Error("Invalid workspace image path.");
  const root = imageDirectory(workspaceDir);
  const segments = workspacePath.slice(IMAGE_DIR.length + 1).split("/");
  let candidate = root;
  for (const segment of segments) {
    if (!segment || segment === ".") throw new Error("Invalid workspace image path.");
    candidate = path.join(candidate, segment);
    if (fs.lstatSync(candidate).isSymbolicLink()) throw new Error("Workspace image symlinks are not allowed.");
  }
  const resolved = fs.realpathSync(candidate);
  if (resolved !== candidate || !resolved.startsWith(root + path.sep)) throw new Error("Unsafe workspace image path.");
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > MAX_IMAGE_UPLOAD_BYTES)
      throw new Error("Invalid workspace image file.");
    const bytes = Buffer.alloc(withBytes ? stat.size : Math.min(stat.size, 12));
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(fd, bytes, length, bytes.length - length, length);
      if (!read) throw new Error("Incomplete workspace image file.");
      length += read;
    }
    const mimeType = detectImageMime(bytes);
    if (!mimeType) throw new Error("Unsupported image signature.");
    const basename = path.basename(resolved).replace(/^\d+-[0-9a-f]{8}-/, "");
    const attachment: MessageImageAttachment = { workspacePath, basename, mimeType, sizeBytes: stat.size };
    return { resolved, attachment, bytes };
  } finally {
    fs.closeSync(fd);
  }
}

export function resolveSafeWorkspaceImagePath(workspaceDir: string, workspacePath: string): string {
  return readWorkspaceImage(workspaceDir, workspacePath, false).resolved;
}

export function materializeWireImages(workspaceDir: string, attachments: readonly MessageImageAttachment[]): WireImagePart[] {
  return attachments.flatMap(({ workspacePath }) => {
    try {
      const { attachment, bytes } = readWorkspaceImage(workspaceDir, workspacePath, true);
      return [{ mimeType: attachment.mimeType, basename: attachment.basename, dataBase64: bytes.toString("base64") }];
    } catch {
      return [];
    }
  });
}

export function isImageInputRejectionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const { status, body, message } = err as { status?: number; body?: string; message?: string };
  return (status === 400 || status === 422) && /\b(?:image|vision|multimodal|input_image|image_url)\b/i.test([body, message].join("\n"));
}
