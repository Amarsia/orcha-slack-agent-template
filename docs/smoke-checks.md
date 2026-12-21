# Slack template smoke checks

Use a private test workspace and the app manifest in this repo. Invite the app to a public and a private channel if you want to check both visibility paths. Make sure the project can run the configured Orcha model before checking Slack delivery.

1. In a channel, send ordinary text. The bot should stay silent. Mention the app and ask it to remember a short test word. Expect one reply in the message's thread, with no top-level broadcast.
2. Reply in that thread without mentioning the app and ask it to repeat the word. Expect an answer in the same thread. An unmentioned reply in a thread the bot never joined should get no answer.
3. DM the app and ask it to remember a different word. Send a second top-level DM to recall it. Neither the DM nor the channel thread should see the other conversation's word.
4. Send two follow-ups to an engaged thread quickly. Expect both to complete in order. Editing a message or the app posting its own answer should not start another run.
5. Restart the process without changing its storage. Follow up in the same Slack thread and DM. Their Orcha conversations should continue.
6. In the web preview, check a channel mention, an unmentioned thread follow-up, and a DM. Open a separate browser profile to check that it cannot see or resume the first browser's mock chat (a different device ID). Nothing typed in the web preview should appear in Slack.

References: [Slack Bolt starter template](https://github.com/slack-samples/bolt-js-starter-template), [Slack agent examples](https://docs.slack.dev/tools/bolt-js/concepts/adding-agent-features/).
