import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { isSupportedAttachmentMime } from "@/slack/attachments";

export type PreviewContextMessage = {
  author: string;
  role: "user" | "assistant";
  text: string;
  timestamp: string;
};

export type PreviewContextEntry = {
  channelMessages: PreviewContextMessage[];
  threadMessages: PreviewContextMessage[];
};

const PREVIEW_STORE_KEY = Symbol.for("orcha.slack.previewContext");
const MAX_ENTRIES = 200;
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

function getStore(): Map<string, PreviewContextEntry> {
  const host = globalThis as Record<symbol, Map<string, PreviewContextEntry> | undefined>;
  host[PREVIEW_STORE_KEY] ??= new Map<string, PreviewContextEntry>();
  return host[PREVIEW_STORE_KEY];
}

export function setPreviewContext(
  deviceId: string,
  scope: string,
  entry: PreviewContextEntry,
): void {
  const store = getStore();
  const key = `${deviceId}:${scope}`;
  store.delete(key);
  store.set(key, entry);
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
}

export type PreviewAttachmentInput = {
  name: string;
  mimeType: string;
  dataBase64: string;
};

export async function savePreviewAttachments(
  items: PreviewAttachmentInput[] | undefined,
): Promise<Array<{ filePath: string; mimeType: string }>> {
  if (!items?.length) return [];
  const uploadsDir = resolve(".orcha/uploads/web");
  await mkdir(uploadsDir, { recursive: true, mode: 0o700 });

  const saved: Array<{ filePath: string; mimeType: string }> = [];
  for (const item of items.slice(0, MAX_ATTACHMENTS)) {
    const mimeType = item.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!mimeType || !isSupportedAttachmentMime(mimeType)) continue;
    const bytes = Buffer.from(item.dataBase64, "base64");
    if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) continue;

    const cleaned = item.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-48) || "upload";
    const ext = extname(cleaned) || ".bin";
    const safeName = extname(cleaned) ? cleaned : `${cleaned}${ext}`;
    const filePath = join(uploadsDir, `${randomUUID()}-${safeName}`);
    await writeFile(filePath, bytes, { mode: 0o600 });
    saved.push({ filePath, mimeType });
  }
  return saved;
}
