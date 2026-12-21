import { mkdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type { AgentContentInput } from "orchajs";

export type SlackFileLike = {
  id?: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
};

const MAX_FILES = 4;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const SUPPORTED_MIME_PREFIXES = ["image/", "text/"];
const SUPPORTED_EXACT_MIMES = new Set([
  "application/pdf",
  "application/json",
  "application/xml",
]);

export function isSupportedAttachmentMime(mimeType: string): boolean {
  if (SUPPORTED_EXACT_MIMES.has(mimeType)) return true;
  return SUPPORTED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

function sanitizeFileName(name: string, fallbackExt: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-64);
  if (cleaned && extname(cleaned)) return cleaned;
  return `${cleaned || "attachment"}${fallbackExt}`;
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case "image/png": return ".png";
    case "image/jpeg": return ".jpg";
    case "image/webp": return ".webp";
    case "image/gif": return ".gif";
    case "application/pdf": return ".pdf";
    case "application/json": return ".json";
    case "text/markdown": return ".md";
    case "text/csv": return ".csv";
    default: return ".txt";
  }
}

export async function downloadSlackAttachments(
  files: SlackFileLike[] | undefined,
  botToken: string,
): Promise<Array<{ filePath: string; mimeType: string }>> {
  if (!files?.length) return [];
  const uploadsDir = resolve(".orcha/uploads/slack");
  await mkdir(uploadsDir, { recursive: true, mode: 0o700 });

  const results: Array<{ filePath: string; mimeType: string }> = [];
  for (const file of files.slice(0, MAX_FILES)) {
    const url = file.url_private_download ?? file.url_private;
    const mimeType = file.mimetype?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!url || !mimeType || !isSupportedAttachmentMime(mimeType)) continue;
    if (typeof file.size === "number" && file.size > MAX_FILE_BYTES) continue;

    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${botToken}` },
      });
      if (!response.ok) continue;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_FILE_BYTES) continue;

      const safeName = sanitizeFileName(
        file.name ?? "file",
        extensionForMime(mimeType),
      );
      const id = (file.id ?? `${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "");
      const filePath = join(uploadsDir, `${id}-${safeName}`);
      await writeFile(filePath, bytes, { mode: 0o600 });
      results.push({ filePath, mimeType });
    } catch {
      // Skip unreadable attachment without failing the entire message turn.
    }
  }
  return results;
}

export function buildAgentContent(
  text: string,
  files: Array<{ filePath: string; mimeType: string }>,
): AgentContentInput {
  if (!files.length) return text;
  const items: Array<string | { filePath: string; mimeType: string }> = [];
  if (text) items.push(text);
  for (const file of files) {
    items.push({ filePath: file.filePath, mimeType: file.mimeType });
  }
  return items as AgentContentInput;
}
