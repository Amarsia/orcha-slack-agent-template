# Orcha Slack Agent Template

![Orcha Slack Agent Preview](docs/preview.png)

Orbit is a Slack AI teammate built with [OrchaJS](https://github.com/Amarsia/orcha)
and [Slack Bolt Socket Mode](https://docs.slack.dev/tools/bolt-js/concepts/socket-mode/).
Hono serves a Vite/React preview that exercises the same assistant without sending
messages to Slack or sharing Slack conversation history.

## Set up Slack

1. In [Slack API apps](https://api.slack.com/apps), create an app from
   `slack-app-manifest.yml`. For an existing installation, save the updated
   manifest and reinstall the app to grant the new scopes.
2. Under **Basic Information → App-Level Tokens**, create an app-level token
   (`xapp-`) with `connections:write`. Socket Mode does not need a public Slack
   events endpoint or a signing secret.
3. Install the app into your workspace and copy the bot token (`xoxb-`).
4. Invite it to the conversations where it should respond. Mention it once to
   engage a channel or group DM thread, or open a direct message to the bot.

The manifest grants `app_mentions:read` for the `app_mention` invocation and
`chat:write` for posting replies. `im:history` delivers `message.im` for direct
messages. `channels:history`, `groups:history`, and `mpim:history` deliver
`message.channels`, `message.groups`, and `message.mpim` in conversations where
the app is a member. The worker uses those events only for replies in already
engaged threads; it does not fetch prior Slack messages, answer unrelated
channel posts, or request permission to post in channels it has not joined.
This template uses ordinary Slack conversations, not Slack's separate
Agents & AI Apps surface (`assistant:write` is not required).

## Configure and run

Requires Node.js 22.13 or newer and an Amarsia project key.

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Set `AMARSIA_PROJECT_KEY` in `.env.local` for inference and cloud session sync.
Set `SLACK_BOT_TOKEN` and `SLACK_APP_TOKEN` to connect Slack; without both, the
preview can still use Amarsia. `AMARSIA_API_URL` optionally overrides the Amarsia
endpoint. The browser preview stores a random device ID in `localStorage` and sends
it as `X-Device-Id`; no secret is required.

Open [http://localhost:3000](http://localhost:3000). Vite proxies `/api` to the
local Hono server in development. `npm run dev:server` starts only the API and
Socket Mode integration; `npm run dev:web` starts only Vite.

## Conversations and delivery

- **Channel or group DM:** `@Orbit` engages that thread. Subsequent human text
  replies in the same thread continue the conversation without another mention.
  The reply always stays in the source thread.
- **Direct message:** Any human text message continues that DM's Orcha session.
  A threaded DM receives its reply in that thread.
- **Preview:** `GET /api/config` returns the bot name, description, and Slack
  status. `POST /api/chat` accepts `{content, scope, sessionId?}` and streams
  newline-delimited `session`, `snapshot`, `result`, and `error` frames. A
  session can resume only for the same browser device (`X-Device-Id`) and preview
  scope. Native Slack session IDs
  cannot be resumed from the preview.

The worker seeds its local conversation index from Orcha metadata, keeping the
previous workspace/channel/thread mapping without scanning all sessions for
each message. It ignores bot and system messages, serializes work per
conversation, and retains event and message receipts locally for seven days to
suppress duplicates across Slack reconnects and restarts. A receipt is
recorded before generation: if the process dies after claiming a message but
before posting, send a new message to retry. Slack delivery is not exactly once.
The receive path does not fetch history from Slack, so old messages are not
available to the model unless already part of its Orcha conversation.

## Deploy and customize

```bash
npm run build
npm start
```

Production runs Hono and Bolt in one Node process. Hono serves `dist/web` and the
server bundle contains the compiled Orcha agent. Set `PORT` (default `3000`)
and `HOST` as needed. For Docker:

```bash
docker build -t orcha-slack-agent .
docker run --env-file .env.local -p 3000:3000 \
  -v orcha-slack-sessions:/data/sessions orcha-slack-agent
```

Run one replica for each Slack installation. Persist `ORCHA_SESSION_DIRECTORY`
to keep the local Orcha cloud cache, unsent cloud events, and Slack receipts
across container replacements. It defaults to `.orcha/sessions` outside Docker
and `/data/sessions` in the container. If reusing an existing bind mount, make it
writable by the container's `node` user (UID 1000). Amarsia backs the Orcha
conversation history; it does not back up the local Slack index or receipts.

Edit `config/bot.ts` and `slack-app-manifest.yml` to change the bot identity,
`web/` to change the preview, and `orcha/assistant/` to change the model,
instructions, or behavior. `npm run agent:playground` and `npm run agent:test`
use the configured inference provider.

The web preview does not require Slack sign-in. Restrict its deployment or
apply traffic limits if you do not want anyone who can reach it to use inference.

See [smoke checks](docs/smoke-checks.md) for a manual setup and conversation check.

## License

MIT
