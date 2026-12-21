import { App, LogLevel, SocketModeReceiver } from "@slack/bolt";

import { botConfig } from "@/config/bot";
import { createWorkQueue, getAssistant, outputText, sessionName } from "@/server/assistant";
import { getSlackTokens, hasAmarsiaKey, stateDirectory } from "@/server/env";
import { buildAgentContent, downloadSlackAttachments, type SlackFileLike } from "./attachments";
import { markdownToSlackMrkdwn, splitSlackMessage } from "./format";
import { openSlackReceipts } from "./receipts";

type SlackMessage = {
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
  text?: string;
  user?: string;
  bot_id?: string;
  app_id?: string;
  subtype?: string;
  hidden?: boolean;
  files?: SlackFileLike[];
};

const SHARED_CHANNELS = new Set(["channel", "group", "mpim"]);
const FAILURE_REPLY = "I couldn’t complete that request. Please try sending a new message.";
const RESET_REPLY = "Started a fresh session. What would you like to work on next?";
const STREAM_UPDATE_MS = 900;
const STATUS = {
  not_configured: "Slack is not configured.",
  connecting: "Slack is connecting.",
  online: "Slack is connected.",
  offline: "Slack is offline.",
} as const;

export function createSlackWorker() {
  const queue = createWorkQueue();
  const tokens = getSlackTokens();
  const userNameCache = new Map<string, { name: string; expiresAt: number }>();
  let status: keyof typeof STATUS = tokens && hasAmarsiaKey() ? "connecting" : "not_configured";
  let stopping = false;
  let app: App | undefined;
  let receipts: ReturnType<typeof openSlackReceipts> | undefined;

  async function resolveDisplayName(client: App["client"], userId: string): Promise<string> {
    const cached = userNameCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) return cached.name;
    try {
      const info = await client.users.info({ user: userId });
      const profile = info.user?.profile;
      const name =
        profile?.display_name?.trim() ||
        profile?.real_name?.trim() ||
        info.user?.name ||
        userId;
      userNameCache.set(userId, { name, expiresAt: Date.now() + 30 * 60 * 1000 });
      return name;
    } catch {
      return userId;
    }
  }

  async function start() {
    if (!tokens || !hasAmarsiaKey()) return;

    try {
      const store = openSlackReceipts(stateDirectory());
      receipts = store;
      let indexing: Promise<void> | undefined;

      async function indexExistingSessions() {
        if (store.isIndexed()) return;
        await (indexing ??= (async () => {
          const assistant = await getAssistant();
          for (let page = 1; ; page++) {
            const sessions = await assistant.list({ page, pageSize: 100, metadata: { surface: "slack" } });
            for (const session of sessions.items) {
              const key = session.metadata.slackConversationKey;
              if (typeof key === "string") store.adoptSession(key, session.sessionId);
            }
            if (!sessions.hasMore) break;
          }
          store.markIndexed();
        })().finally(() => { indexing = undefined; }));
      }

      const receiver = new SocketModeReceiver({
        appToken: tokens.appToken,
        autoReconnectEnabled: true,
        logLevel: LogLevel.WARN,
      });
      const bolt = new App({
        token: tokens.token,
        socketMode: true,
        receiver,
        ignoreSelf: true,
        logLevel: LogLevel.WARN,
        clientOptions: { retryConfig: { retries: 0 }, rejectRateLimitedCalls: true, timeout: 15_000 },
      });
      app = bolt;

      receiver.client.on("connected", () => { if (!stopping) status = "online"; });
      receiver.client.on("reconnecting", () => { if (!stopping) status = "connecting"; });
      receiver.client.on("disconnected", () => { if (!stopping) status = "offline"; });
      bolt.error(async (error) => {
        console.error("[slack] Bolt event failed:", error.code ?? "unknown_error");
      });

      // Native Slack AI Assistant hooks (gracefully ignored on workspaces without Assistant enabled).
      bolt.event("assistant_thread_started", async ({ event, client }) => {
        const channelId = event.assistant_thread?.channel_id;
        const threadTs = event.assistant_thread?.thread_ts;
        if (!channelId || !threadTs) return;
        await client.assistant.threads.setSuggestedPrompts({
          channel_id: channelId,
          thread_ts: threadTs,
          title: "Try asking:",
          prompts: botConfig.capabilities.slice(0, 4).map((cap) => ({
            title: cap.title,
            message: cap.command.replace(/^@\S+\s+/, ""),
          })),
        }).catch(() => undefined);
      });

      bolt.command("/new", async ({ ack, command, respond }) => {
        await ack();
        const teamId = command.team_id;
        const channelId = command.channel_id;
        if (!teamId || !channelId) return;
        const key = channelId.startsWith("D")
          ? `${teamId}:dm:${channelId}`
          : `${teamId}:channel:${channelId}`;
        store.clearSession(key);
        await respond({ response_type: "ephemeral", text: RESET_REPLY });
      });

      async function receive(
        kind: "mention" | "message",
        message: SlackMessage,
        eventId: string,
        teamId: string | undefined,
        botUserId: string | undefined,
        client: App["client"],
      ) {
        const { channel, ts, user } = message;
        const allowedSubtype = !message.subtype || message.subtype === "file_share";
        if (
          stopping || !teamId || !channel || !ts || !eventId || !user ||
          !botUserId || user === botUserId || message.bot_id || message.app_id ||
          !allowedSubtype || message.hidden
        ) return;

        const direct = message.channel_type === "im" || (kind === "mention" && channel.startsWith("D"));
        const invocation = kind === "mention";
        const mention = `<@${botUserId}>`;
        const threadTs = direct ? message.thread_ts : (message.thread_ts ?? ts);
        const rawText = message.text ?? "";

        if (!invocation && !direct) {
          if (
            !message.channel_type || !SHARED_CHANNELS.has(message.channel_type) ||
            !message.thread_ts || message.thread_ts === ts
          ) return;
          // Slack delivers tagged thread posts as both message + app_mention; app_mention owns them.
          if (rawText.includes(mention)) return;
        }

        const cleanedText = rawText.replaceAll(mention, "").trim();
        const hasFiles = Boolean(message.files?.length);
        if (!cleanedText && !hasFiles && !invocation) return;

        // Separate DM threads from top-level DMs so DM threads don't pollute the main DM session.
        const key = direct
          ? (threadTs ? `${teamId}:dm:${channel}:thread:${threadTs}` : `${teamId}:dm:${channel}`)
          : `${teamId}:channel:${channel}:thread:${threadTs}`;
        const messageKey = `${teamId}:${channel}:${ts}`;

        const postChunk = async (mrkdwn: string) => {
          return client.chat.postMessage({
            channel,
            ...(threadTs ? { thread_ts: threadTs } : {}),
            text: mrkdwn,
            mrkdwn: true,
            unfurl_links: false,
            unfurl_media: false,
          });
        };

        await queue.run(key, async () => {
          let conversation = store.getConversation(key);
          if (!conversation) {
            try {
              await indexExistingSessions();
            } catch {
              if ((invocation || direct) && store.claim(eventId, messageKey)) {
                await postChunk(FAILURE_REPLY);
              }
              return;
            }
            conversation = store.getConversation(key);
          }

          if (!invocation && !direct && !conversation) return;
          if (!store.claim(eventId, messageKey, key)) return;

          // Handle explicit session reset (/new or /reset).
          if (/^\/(?:new|reset)(?:\s|$)/i.test(cleanedText)) {
            store.clearSession(key);
            await postChunk(RESET_REPLY);
            return;
          }

          if (!cleanedText && !hasFiles) {
            await postChunk("What would you like help with?");
            return;
          }

          // Thinking indicators: reaction + Slack Assistant thread status (when applicable).
          await client.reactions.add({ channel, timestamp: ts, name: "eyes" }).catch(() => undefined);
          if (direct && threadTs) {
            await client.assistant.threads.setStatus({
              channel_id: channel,
              thread_ts: threadTs,
              status: "is thinking…",
            }).catch(() => undefined);
          }

          let streamTs: string | undefined;
          let lastUpdateAt = 0;
          let lastSentText = "";
          let output = FAILURE_REPLY;

          try {
            const [attachments, speaker] = await Promise.all([
              downloadSlackAttachments(message.files, tokens.token),
              direct ? Promise.resolve(undefined) : resolveDisplayName(client, user),
            ]);
            const textForAgent = speaker
              ? `[${speaker}]: ${cleanedText || "(attached file)"}`
              : (cleanedText || "Please inspect the attached file.");
            const agentContent = buildAgentContent(textForAgent, attachments);

            const assistant = await getAssistant();
            const sessionId = conversation?.sessionId;
            const execution = sessionId
              ? assistant.resume(sessionId, { content: agentContent })
              : assistant.run({
                  content: agentContent,
                  name: sessionName(cleanedText || "Attachment"),
                  metadata: {
                    surface: "slack",
                    slackConversationKey: key,
                    slackTeamId: teamId,
                    slackChannelId: channel,
                    ...(user ? { slackUserId: user } : {}),
                    ...(threadTs ? { slackThreadTs: threadTs } : {}),
                  },
                });

            if (!sessionId && direct && threadTs && cleanedText) {
              void client.assistant.threads.setTitle({
                channel_id: channel,
                thread_ts: threadTs,
                title: sessionName(cleanedText),
              }).catch(() => undefined);
            }

            // Stream progressive updates into Slack via throttled chat.update.
            for await (const snapshot of execution.stream) {
              if (snapshot.status !== "streaming") continue;
              const raw = outputText(snapshot.output).trim();
              if (!raw || raw === lastSentText) continue;
              const now = Date.now();
              if (streamTs && now - lastUpdateAt < STREAM_UPDATE_MS) continue;
              const preview = markdownToSlackMrkdwn(raw).slice(0, 3_450);
              if (!preview || preview === lastSentText) continue;
              lastSentText = preview;
              lastUpdateAt = now;
              if (!streamTs) {
                const posted = await postChunk(`${preview} ▌`).catch(() => undefined);
                if (typeof posted?.ts === "string") streamTs = posted.ts;
              } else {
                await client.chat.update({
                  channel,
                  ts: streamTs,
                  text: `${preview} ▌`,
                }).catch(() => undefined);
              }
            }

            const result = await execution.result;
            if (!sessionId && (result.status === "completed" ||
                await assistant.get(execution.sessionId).then(() => true, () => false))) {
              store.setSession(key, execution.sessionId);
            } else if (sessionId && result.status === "failed" && result.error.code === "session_not_found") {
              store.clearSession(key);
            }
            if (result.status !== "completed") throw new Error("Run did not complete");
            output = outputText(result.output).trim();
            if (!output) throw new Error("Empty response");
          } catch {
            console.error("[slack] Assistant did not complete a response.");
            output = FAILURE_REPLY;
          } finally {
            await client.reactions.remove({ channel, timestamp: ts, name: "eyes" }).catch(() => undefined);
            if (direct && threadTs) {
              await client.assistant.threads.setStatus({
                channel_id: channel,
                thread_ts: threadTs,
                status: "",
              }).catch(() => undefined);
            }
          }

          const chunks = splitSlackMessage(output);
          if (!chunks.length) return;
          if (streamTs) {
            await client.chat.update({
              channel,
              ts: streamTs,
              text: chunks[0],
            }).catch(async () => {
              await postChunk(chunks[0]);
            });
            for (const extra of chunks.slice(1)) {
              await postChunk(extra);
            }
          } else {
            for (const chunk of chunks) {
              await postChunk(chunk);
            }
          }
        });
      }

      bolt.event("app_mention", async ({ event, body, context, client }) => {
        await receive("mention", event as SlackMessage, body.event_id, context.teamId ?? body.team_id, context.botUserId, client);
      });
      bolt.event("message", async ({ event, body, context, client }) => {
        await receive("message", event as SlackMessage, body.event_id, context.teamId ?? body.team_id, context.botUserId, client);
      });

      await bolt.start();
    } catch {
      if (!stopping) {
        status = "offline";
        console.error("[slack] Socket Mode startup failed. Check credentials and connectivity, then restart.");
      }
    }
  }

  return {
    start,
    status: () => STATUS[status],
    async stop() {
      stopping = true;
      status = "offline";
      try {
        await app?.stop();
      } finally {
        await queue.drain();
        receipts?.close();
      }
    },
  };
}
