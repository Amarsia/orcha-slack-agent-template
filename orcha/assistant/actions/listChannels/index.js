export default async function listChannels(parameters) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const query = typeof parameters?.query === "string" ? parameters.query.trim().toLowerCase() : "";
  const rawLimit = Number(parameters?.limit ?? 50);
  const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
  const types = typeof parameters?.types === "string" && parameters.types.trim()
    ? parameters.types.trim()
    : "public_channel,private_channel";

  const url = `https://slack.com/api/conversations.list?types=${encodeURIComponent(types)}&exclude_archived=true&limit=200`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json();

  if (!data?.ok || !Array.isArray(data.channels)) {
    throw new Error(`Slack API conversations.list failed (${String(data?.error ?? res.status)}).`);
  }

  let channels = data.channels.map((ch) => ({
    id: String(ch.id ?? ""),
    name: String(ch.name ?? ""),
    isPrivate: Boolean(ch.is_private),
    isMember: Boolean(ch.is_member),
    numMembers: typeof ch.num_members === "number" ? ch.num_members : 0,
    topic: String(ch.topic?.value ?? ""),
    purpose: String(ch.purpose?.value ?? ""),
  }));

  if (query) {
    channels = channels.filter((c) =>
      `${c.name} ${c.topic} ${c.purpose}`.toLowerCase().includes(query),
    );
  }

  return { channels: channels.slice(0, limit) };
}
