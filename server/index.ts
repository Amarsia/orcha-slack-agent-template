import "./env";
import { serve } from "@hono/node-server";

import { createSlackWorker } from "@/slack/worker";
import { createApp } from "./app";
import { closeAssistant } from "./assistant";

const production = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT) || (production ? 3000 : 3001);
const hostname = process.env.HOST || (production ? "0.0.0.0" : "127.0.0.1");
const slack = createSlackWorker();
const { app, stop } = createApp(slack.status);
const server = serve({ fetch: app.fetch, hostname, port }, () => {
  console.log(`[web] Listening on http://${hostname}:${port}`);
});

void slack.start();

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => process.exit(1), 25_000);
  deadline.unref();
  const http = new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  void (async () => {
    const stopped = await Promise.allSettled([http, stop(), slack.stop()]);
    try {
      await closeAssistant();
    } catch {
      console.error("[orcha] Could not flush the agent store on shutdown.");
      process.exit(1);
    }
    process.exit(stopped.some((result) => result.status === "rejected") ? 1 : 0);
  })();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
