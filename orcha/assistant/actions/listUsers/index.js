export default async function listUsers(parameters) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error("Not connected to Slack: SLACK_BOT_TOKEN is not configured.");
  }

  const query = typeof parameters?.query === "string" ? parameters.query.trim().toLowerCase() : "";
  const includeBots = Boolean(parameters?.includeBots);
  const rawLimit = Number(parameters?.limit ?? 50);
  const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));

  const res = await fetch("https://slack.com/api/users.list?limit=200", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();

  if (!data?.ok || !Array.isArray(data.members)) {
    throw new Error(`Slack API users.list failed (${String(data?.error ?? res.status)}).`);
  }

  let users = data.members
    .filter((m) => !m.deleted && (includeBots || (!m.is_bot && m.id !== "USLACKBOT")))
    .map((m) => ({
      id: String(m.id ?? ""),
      username: String(m.name ?? ""),
      displayName: String(m.profile?.display_name ?? ""),
      realName: String(m.profile?.real_name ?? m.real_name ?? ""),
      title: String(m.profile?.title ?? ""),
      email: String(m.profile?.email ?? ""),
      timezone: String(m.tz ?? ""),
      statusText: String(m.profile?.status_text ?? ""),
      isBot: Boolean(m.is_bot),
      isAdmin: Boolean(m.is_admin),
    }));

  if (query) {
    users = users.filter((u) =>
      `${u.displayName} ${u.realName} ${u.username} ${u.email} ${u.title}`.toLowerCase().includes(query),
    );
  }

  return { users: users.slice(0, limit) };
}
