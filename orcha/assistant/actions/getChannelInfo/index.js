export default async function getChannelInfo(parameters, context) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const metadata = context?.metadata ?? {};
  const channelId =
    (typeof parameters?.channelId === "string" && parameters.channelId.trim()) ||
    (typeof metadata.slackChannelId === "string" ? metadata.slackChannelId : "");

  if (!channelId) {
    throw new Error("No Slack channelId is available for this session. Provide a channelId.");
  }

  const res = await fetch(
    `https://slack.com/api/conversations.info?channel=${encodeURIComponent(channelId)}&include_num_members=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const data = await res.json();

  if (!data?.ok || !data.channel) {
    throw new Error(`Slack API conversations.info failed (${String(data?.error ?? res.status)}).`);
  }

  const ch = data.channel;
  return {
    channel: {
      id: String(ch.id ?? channelId),
      name: String(ch.name ?? ch.id ?? ""),
      isPrivate: Boolean(ch.is_private),
      isIm: Boolean(ch.is_im),
      numMembers: typeof ch.num_members === "number" ? ch.num_members : 0,
      topic: String(ch.topic?.value ?? ""),
      purpose: String(ch.purpose?.value ?? ""),
    },
  };
}
