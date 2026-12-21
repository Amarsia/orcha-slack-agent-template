export default async function searchMessages(parameters) {
  const userToken = process.env.SLACK_USER_TOKEN?.trim();
  const botToken = process.env.SLACK_BOT_TOKEN?.trim();
  if (!userToken && !botToken) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const query = typeof parameters?.query === "string" ? parameters.query.trim() : "";
  const rawLimit = Number(parameters?.limit ?? 15);
  const limit = Math.max(1, Math.min(30, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 15));
  const channelId = typeof parameters?.channelId === "string" ? parameters.channelId.trim() : "";

  if (!query) {
    throw new Error("A non-empty search query is required.");
  }

  if (userToken) {
    const fullQuery = channelId ? `${query} in:<#${channelId}>` : query;
    const res = await fetch(
      `https://slack.com/api/search.messages?query=${encodeURIComponent(fullQuery)}&count=${limit}`,
      { headers: { Authorization: `Bearer ${userToken}` } },
    );
    const data = await res.json();
    if (data?.ok && Array.isArray(data.messages?.matches)) {
      return {
        matches: data.messages.matches.slice(0, limit).map((m) => ({
          channelId: String(m.channel?.id ?? ""),
          channelName: String(m.channel?.name ?? ""),
          author: String(m.username ?? m.user ?? "Unknown"),
          text: String(m.text ?? ""),
          ts: String(m.ts ?? ""),
          timestamp: m.ts ? new Date(Number.parseFloat(m.ts) * 1000).toISOString() : "",
        })),
      };
    }
  }

  if (!botToken) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  let channels = [];
  if (channelId) {
    channels = [{ id: channelId, name: channelId }];
  } else {
    const listRes = await fetch(
      "https://slack.com/api/conversations.list?types=public_channel,private_channel&exclude_archived=true&limit=25",
      { headers: { Authorization: `Bearer ${botToken}` } },
    );
    const listData = await listRes.json();
    if (!listData?.ok || !Array.isArray(listData.channels)) {
      throw new Error(`Slack API conversations.list failed (${String(listData?.error ?? listRes.status)}).`);
    }
    channels = listData.channels
      .filter((c) => c.is_member)
      .slice(0, 10)
      .map((c) => ({ id: String(c.id), name: String(c.name ?? c.id) }));
  }

  const needle = query.toLowerCase();
  const matches = [];
  for (const ch of channels) {
    const histRes = await fetch(
      `https://slack.com/api/conversations.history?channel=${encodeURIComponent(ch.id)}&limit=50`,
      { headers: { Authorization: `Bearer ${botToken}` } },
    );
    const histData = await histRes.json();
    if (!histData?.ok || !Array.isArray(histData.messages)) continue;
    for (const item of histData.messages) {
      const text = typeof item?.text === "string" ? item.text : "";
      if (!text.toLowerCase().includes(needle)) continue;
      const ts = typeof item?.ts === "string" ? item.ts : "";
      matches.push({
        channelId: ch.id,
        channelName: ch.name,
        author: String(item?.user ?? item?.username ?? "Unknown"),
        text,
        ts,
        timestamp: ts ? new Date(Number.parseFloat(ts) * 1000).toISOString() : "",
      });
      if (matches.length >= limit) break;
    }
    if (matches.length >= limit) break;
  }

  return { matches };
}
