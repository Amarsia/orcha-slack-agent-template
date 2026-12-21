export default async function sendMessage(parameters) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const text = typeof parameters?.text === "string" ? parameters.text.trim() : "";
  let channelId = typeof parameters?.channelId === "string" ? parameters.channelId.trim() : "";
  const userId = typeof parameters?.userId === "string" ? parameters.userId.trim() : "";
  const threadTs = typeof parameters?.threadTs === "string" ? parameters.threadTs.trim() : "";

  if (!text) {
    throw new Error("Message text cannot be empty.");
  }
  if (!channelId && !userId) {
    throw new Error("Provide either channelId or userId.");
  }

  if (!channelId && userId) {
    const openRes = await fetch("https://slack.com/api/conversations.open", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ users: userId }),
    });
    const openData = await openRes.json();
    if (!openData?.ok || !openData.channel?.id) {
      throw new Error(`Slack API conversations.open failed (${String(openData?.error ?? openRes.status)}).`);
    }
    channelId = String(openData.channel.id);
  }

  const postRes = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      channel: channelId,
      text,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    }),
  });
  const postData = await postRes.json();

  if (!postData?.ok) {
    throw new Error(`Slack API chat.postMessage failed (${String(postData?.error ?? postRes.status)}).`);
  }

  return {
    ok: true,
    channelId: String(postData.channel ?? channelId),
    ts: String(postData.ts ?? ""),
  };
}
