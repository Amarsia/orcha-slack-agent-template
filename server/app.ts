import { randomUUID } from "node:crypto";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";

import { botConfig } from "@/config/bot";
import { buildAgentContent } from "@/slack/attachments";
import { createWorkQueue, getAssistant, outputText, sessionName } from "./assistant";
import { deviceIdFrom } from "./device";
import { hasAmarsiaKey } from "./env";
import {
  savePreviewAttachments,
  setPreviewContext,
  type PreviewAttachmentInput,
  type PreviewContextMessage,
} from "./preview-context";

type Frame =
  | { type: "session"; sessionId: string }
  | { type: "snapshot" | "result"; text: string }
  | { type: "error"; error: string };

const headers = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
  "X-Content-Type-Options": "nosniff",
};
const encoder = new TextEncoder();
const frame = (value: Frame) => `${JSON.stringify(value)}\n`;

function chatError(c: Context, status: 400 | 403 | 404 | 413 | 415 | 500 | 503, error: string) {
  return c.body(frame({ type: "error", error }), status, headers);
}

function sameOrigin(c: Context) {
  const site = c.req.header("Sec-Fetch-Site");
  if (site === "same-origin") return true;
  if (site === "cross-site" || site === "same-site") return false;
  const origin = c.req.header("Origin");
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return /^https?:$/.test(url.protocol) && url.host === new URL(c.req.url).host;
  } catch {
    return false;
  }
}

function normalizeContextMessages(raw: unknown): PreviewContextMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: PreviewContextMessage[] = [];
  for (const item of raw.slice(-50)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === "string" ? rec.text.trim() : "";
    if (!text) continue;
    out.push({
      author: typeof rec.author === "string" ? rec.author.slice(0, 80) : "User",
      role: rec.role === "assistant" ? "assistant" : "user",
      text: text.slice(0, 4_000),
      timestamp: typeof rec.timestamp === "string" ? rec.timestamp.slice(0, 64) : "",
    });
  }
  return out;
}

function normalizeAttachments(raw: unknown): PreviewAttachmentInput[] {
  if (!Array.isArray(raw)) return [];
  const out: PreviewAttachmentInput[] = [];
  for (const item of raw.slice(0, 4)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.name === "string" &&
      typeof rec.mimeType === "string" &&
      typeof rec.dataBase64 === "string"
    ) {
      out.push({ name: rec.name, mimeType: rec.mimeType, dataBase64: rec.dataBase64 });
    }
  }
  return out;
}

export function createApp(getSlackStatus: () => string) {
  const app = new Hono();
  const queue = createWorkQueue();
  let accepting = true;

  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/api/config", (c) => {
    c.header("Cache-Control", "no-store");
    const { name, description } = botConfig;
    return c.json({ name, description, status: getSlackStatus() });
  });

  app.post("/api/chat", bodyLimit({
    maxSize: 12 * 1024 * 1024,
    onError: (c) => chatError(c, 413, "Request body is too large."),
  }), async (c) => {
    if (!sameOrigin(c)) return chatError(c, 403, "Use the preview from this site.");
    if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") ?? "")) {
      return chatError(c, 415, "Use an application/json request body.");
    }
    if (!accepting || !hasAmarsiaKey()) {
      return chatError(c, 503, "The preview is not available. Check the Amarsia configuration.");
    }

    const deviceId = deviceIdFrom(c);
    if (!deviceId) return chatError(c, 400, "A device ID is required.");

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return chatError(c, 400, "Request body must be valid JSON.");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return chatError(c, 400, "Request body must be a JSON object.");
    }

    const input = body as {
      content?: unknown;
      scope?: unknown;
      sessionId?: unknown;
      channelMessages?: unknown;
      threadMessages?: unknown;
      attachments?: unknown;
    };
    const content = typeof input.content === "string" ? input.content.trim() : "";
    const rawAttachments = normalizeAttachments(input.attachments);
    if ((!content && !rawAttachments.length) || content.length > 20_000) {
      return chatError(c, 400, "Enter a message of 1–20,000 characters.");
    }
    if (typeof input.scope !== "string" || !input.scope.trim() || input.scope.length > 128) {
      return chatError(c, 400, "Scope must be a non-empty string of at most 128 characters.");
    }
    const scope = input.scope;
    const sessionId = input.sessionId;
    if (sessionId !== undefined && (typeof sessionId !== "string" || !/^ses_[A-Za-z0-9_-]{1,196}$/.test(sessionId))) {
      return chatError(c, 400, "Invalid conversation ID.");
    }

    setPreviewContext(deviceId, scope, {
      channelMessages: normalizeContextMessages(input.channelMessages),
      threadMessages: normalizeContextMessages(input.threadMessages),
    });

    try {
      const savedFiles = await savePreviewAttachments(rawAttachments);
      const agentContent = buildAgentContent(
        content || "Please inspect the attached file.",
        savedFiles,
      );

      const assistant = await getAssistant();
      if (sessionId) {
        const session = await assistant.get(sessionId).catch((error: unknown) => {
          if (error && typeof error === "object" && "code" in error && error.code === "session_not_found") {
            return undefined;
          }
          throw error;
        });
        if (
          session?.metadata.surface !== "web" ||
          session.metadata.deviceId !== deviceId ||
          session.metadata.scope !== scope
        ) {
          return chatError(c, 404, "Conversation not found.");
        }
      }

      if (!accepting) return chatError(c, 503, "The preview is shutting down.");

      let canceled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (value: Frame) => {
            if (!canceled && (value.type !== "snapshot" || (controller.desiredSize ?? 0) > 0)) {
              controller.enqueue(encoder.encode(frame(value)));
            }
          };

          void queue.run(sessionId ?? randomUUID(), async () => {
            try {
              const execution = sessionId
                ? assistant.resume(sessionId, { content: agentContent })
                : assistant.run({
                    content: agentContent,
                    name: sessionName(content || "Attachment"),
                    metadata: { surface: "web", deviceId, scope },
                  });

              send({ type: "session", sessionId: execution.sessionId });
              let previous = "";
              for await (const snapshot of execution.stream) {
                if (snapshot.status !== "streaming") continue;
                const text = outputText(snapshot.output);
                if (text && text !== previous) send({ type: "snapshot", text });
                previous = text;
              }

              const result = await execution.result;
              const text = outputText(result.output);
              if (result.status !== "completed" || !text.trim()) {
                const detail =
                  result.status === "failed" && result.error?.message
                    ? result.error.message
                    : "Run did not produce a response";
                throw new Error(detail);
              }
              send({ type: "result", text });
            } catch (error) {
              console.error("Preview execution failed", error);
              send({
                type: "error",
                error: error instanceof Error && error.message
                  ? error.message
                  : "The assistant could not complete this response.",
              });
            } finally {
              if (!canceled) controller.close();
            }
          });
        },
        cancel() {
          canceled = true;
        },
      });

      return c.body(stream, 200, headers);
    } catch {
      return chatError(c, 500, "The assistant could not be started.");
    }
  });

  if (process.env.NODE_ENV === "production") {
    app.get("*", serveStatic({ root: "./dist/web" }));
  }

  return {
    app,
    async stop() {
      accepting = false;
      await queue.drain();
    },
  };
}
