export default async function getUserInfo(parameters, context) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const metadata = context?.metadata ?? {};
  const email = typeof parameters?.email === "string" ? parameters.email.trim() : "";
  const userId =
    (typeof parameters?.userId === "string" && parameters.userId.trim()) ||
    (typeof metadata.slackUserId === "string" ? metadata.slackUserId : "");

  if (!email && !userId) {
    throw new Error("No Slack userId or email was provided, and no Slack user is associated with this session.");
  }

  const endpoint = email
    ? `https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent(email)}`
    : `https://slack.com/api/users.info?user=${encodeURIComponent(userId)}`;

  const res = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();

  if (!data?.ok || !data.user) {
    throw new Error(`Slack API user lookup failed (${String(data?.error ?? res.status)}).`);
  }

  const u = data.user;
  const p = u.profile ?? {};
  return {
    user: {
      id: String(u.id ?? ""),
      username: String(u.name ?? ""),
      displayName: String(p.display_name ?? ""),
      realName: String(p.real_name ?? u.real_name ?? ""),
      title: String(p.title ?? ""),
      email: String(p.email ?? ""),
      phone: String(p.phone ?? ""),
      timezone: String(u.tz ?? ""),
      timezoneLabel: String(u.tz_label ?? ""),
      statusText: String(p.status_text ?? ""),
      statusEmoji: String(p.status_emoji ?? ""),
      isBot: Boolean(u.is_bot),
      isAdmin: Boolean(u.is_admin),
      isOwner: Boolean(u.is_owner),
    },
  };
}
