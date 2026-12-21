export default async function addReaction(parameters, context) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const metadata = context?.metadata ?? {};
  const channelId =
    (typeof parameters?.channelId === "string" && parameters.channelId.trim()) ||
    (typeof metadata.slackChannelId === "string" ? metadata.slackChannelId : "");
  const timestamp = typeof parameters?.timestamp === "string" ? parameters.timestamp.trim() : "";
  const name = typeof parameters?.name === "string" ? parameters.name.replace(/^:+|:+$/g, "").trim() : "";

  if (!channelId) {
    throw new Error("No Slack channelId is available for this session. Provide a channelId.");
  }
  if (!timestamp || !name) {
    throw new Error("Both timestamp and emoji name are required.");
  }

  const res = await fetch("https://slack.com/api/reactions.add", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ channel: channelId, timestamp, name }),
  });
  const data = await res.json();

  if (!data?.ok) {
    throw new Error(`Slack API reactions.add failed (${String(data?.error ?? res.status)}).`);
  }

  return { ok: true };
}
