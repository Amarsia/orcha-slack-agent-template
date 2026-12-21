import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";

for (const file of [".env.local", ".env"]) {
  const path = resolve(file);
  if (existsSync(path)) loadEnv({ path });
}

export function getSlackTokens() {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  const appToken = process.env.SLACK_APP_TOKEN?.trim();
  if (!token || !/^xoxb-[A-Za-z0-9-]+$/.test(token)) return undefined;
  if (!appToken || !/^xapp-[A-Za-z0-9-]+$/.test(appToken)) return undefined;
  return { token, appToken };
}

export function hasAmarsiaKey() {
  return Boolean(process.env.AMARSIA_PROJECT_KEY?.trim());
}

export function stateDirectory() {
  return resolve(process.env.ORCHA_SESSION_DIRECTORY?.trim() || ".orcha/sessions");
}
