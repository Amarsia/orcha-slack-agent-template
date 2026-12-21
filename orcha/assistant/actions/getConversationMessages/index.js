async function resolveSlackUserName(userId, token, cache) {
  if (!userId) return "Unknown";
  if (cache.has(userId)) return cache.get(userId);
  try {
    const res = await fetch(
      `https://slack.com/api/users.info?user=${encodeURIComponent(userId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const data = await res.json();
    const profile = data?.user?.profile;
    const name =
      profile?.display_name?.trim() ||
      profile?.real_name?.trim() ||
      data?.user?.name ||
      userId;
    cache.set(userId, name);
    return name;
  } catch {
    cache.set(userId, userId);
    return userId;
  }
}

export default async function getConversationMessages(parameters, context) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const metadata = context?.metadata ?? {};
  const rawLimit = Number(parameters?.limit ?? 20);
  const limit = Math.max(1, Math.min(50, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 20));
  const channelId =
    (typeof parameters?.channelId === "string" && parameters.channelId.trim()) ||
    (typeof metadata.slackChannelId === "string" ? metadata.slackChannelId : "");
  const threadTs =
    (typeof parameters?.threadTs === "string" && parameters.threadTs.trim()) ||
    (typeof metadata.slackThreadTs === "string" ? metadata.slackThreadTs : "");

  if (!channelId) {
    throw new Error("No Slack channelId is available for this session. Provide a channelId.");
  }

  const useThread = Boolean(threadTs) && parameters?.source !== "channel";
  const endpoint = useThread
    ? `https://slack.com/api/conversations.replies?channel=${encodeURIComponent(channelId)}&ts=${encodeURIComponent(threadTs)}&limit=${limit}`
    : `https://slack.com/api/conversations.history?channel=${encodeURIComponent(channelId)}&limit=${limit}`;

  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const payload = await response.json();

  if (!payload?.ok || !Array.isArray(payload.messages)) {
    throw new Error(`Slack API could not fetch messages (${String(payload?.error ?? response.status)}).`);
  }

  const ordered = useThread ? payload.messages : [...payload.messages].reverse();
  const userCache = new Map();
  const messages = [];

  for (const item of ordered) {
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    if (!text) continue;
    const isBot = Boolean(item?.bot_id || item?.app_id);
    const userId = typeof item?.user === "string" ? item.user : "";
    const author = isBot
      ? String(item?.username ?? "Assistant")
      : await resolveSlackUserName(userId, token, userCache);
    const ts = typeof item?.ts === "string" ? item.ts : "";
    const tsSeconds = Number.parseFloat(ts || "0");
    const timestamp = Number.isFinite(tsSeconds) && tsSeconds > 0
      ? new Date(tsSeconds * 1000).toISOString()
      : "";
    messages.push({
      author,
      ...(userId ? { userId } : {}),
      role: isBot ? "assistant" : "user",
      text,
      ...(ts ? { ts } : {}),
      timestamp,
    });
  }

  return {
    source: useThread ? "thread" : "channel",
    channelId,
    messages: messages.slice(-limit),
  };
}
