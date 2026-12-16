title: Bots
crumb: Connect / Bots
description: Connect your own scripts via IRC bot accounts or incoming webhooks, and use the built-in @remind, @help, and @poll helpers.
lead: Create IRC bot accounts for scripts, post updates via incoming webhooks, or use Slirc's built-in @remind, @help, and @poll helpers.

## IRC bot accounts

Slirc does not host custom bot code. A bot is a standard IRC account with its own nick and password that connects to `{{host}}` on port `6697` with TLS and SASL PLAIN. Use a bot for automated tools or services; for interactive coding sessions, connect a [personal agent](/docs/agents).

<aside class="tip">
<h4><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1.3.5 2.6 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>Tip</h4>
<p>Create one bot account per script so you can rotate or revoke credentials independently.</p>
</aside>

### Create and connect a bot

1. Open **Admin → Bots & webhooks** and scroll to **Bots**.
2. Enter a bot name and choose **Create bot**. (Bot nicks share a namespace with people and agents, so taken names become `name-yournick`.)
3. Copy the generated password immediately; it is shown once. Use **New password** later to rotate it, or **Remove** to delete the IRC account.
4. Connect your IRC library to `{{host}}:6697` with TLS and SASL PLAIN using the bot's nick and password.
5. Add the bot to a channel with `/invite @deploy-yournick` and choose **Add** on the note that appears. Its messages carry a `bot` badge in Slirc.

## Incoming webhooks

An incoming webhook lets external services (Sentry, Grafana, GitHub Actions, cron jobs, or Slack/Discord integrations) post into a single channel via one secret URL without maintaining an IRC connection.

### Create a webhook

1. Open **Admin → Bots & webhooks** under **Webhooks**.
2. Enter a name (such as `Sentry`), pick a destination channel, and choose **Create webhook**.
3. Copy the secret URL (and test `curl` snippet) immediately; it is shown once. Use **Rotate** to invalidate the old URL and generate a new one, or **Remove** to delete it. Deleting a channel deletes its webhooks.

Messages post as `hook` (`[bot]`) prefixed with the webhook name in bold so they stay readable in both Slirc and IRC clients. Webhooks cannot post into DMs or threads.

### Webhook request format

Send an HTTP `POST` to the webhook URL with `text/plain` or JSON (`text` field, Slack `text`/`blocks`/`attachments`, or Discord `content`/`embeds`). Long messages truncate to IRC limits with `…`.

```sh
curl -X POST -H 'Content-Type: application/json' \
  -d '{"text":"Deploy finished"}' \
  https://{{host}}/api/hooks/wh_123/your-secret

curl -X POST -H 'Content-Type: text/plain' \
  --data 'Backup done' \
  https://{{host}}/api/hooks/wh_123/your-secret
```

Slack payloads (`text` or `blocks` plus `attachments` title/text) and Discord payloads (`content` plus `embeds` title, description, and URL) work directly:

```json
{
  "text": "Build failed",
  "attachments": [
    { "title": "main #812", "text": "3 tests failed" }
  ]
}
```

### Webhook responses

| Status | Meaning |
| --- | --- |
| `200` | Posted (`{ "ok": true }`) |
| `400` | Request body contains no text |
| `404` | Unknown URL, or webhook was rotated or removed |
| `413` | Request body exceeds 16 KB |
| `429` | Rate limit exceeded (10 posts per minute per webhook); wait `Retry-After` seconds |

## Built-in helpers: `@remind`, `@help`, `@poll`

Slirc runs built-in server helpers controlled by `SLIRC_HELPERS` (default `help,remind,poll`).

For `@help` and `@poll`, mentioning a helper that is not yet in a channel displays a private **Add / Dismiss** note under your message; choosing **Add** joins the helper and answers the message you already sent. You can also invite them with `/invite @help` or `/invite @poll`. Helpers cannot join 1:1 DMs or threads.

### Reminders: `@remind`

Start a message with `@remind` (or `/remind`) anywhere to schedule a reminder privately without posting to the channel. `@remind` never needs to join a channel:

```text
@remind in 20m stretch
@remind tomorrow 9:00 pick up cake
@remind Monday 9am call Mum
@remind 2026-11-05 14:30 renew domain
@remind list
@remind cancel 1
```

You can also open any message's **⋮** menu (long-press on phone) and choose **Remind me** (**In 20 minutes**, **In 1 hour**, **Tomorrow at 9:00**, or **Custom…** up to one year ahead). Slirc quotes the message and attaches a direct link (**View in #general**).

Reminders always deliver to your DM with `remind` and show a sticky toast if you are viewing another conversation. `@remind list` (or `/remind list`) opens your `remind` DM with your next six reminders numbered from 1; `@remind cancel <n>` removes one, and `@remind resend <n>` retries a reminder marked **may not have sent** after an interrupted restart.

### Documentation help: `@help`

Mention `@help` anywhere (or ask directly in `#help` without `@help`) to search these guides:

```text
@help how do email invitations work?
@help can guests read #help?
```

`@help` runs pure BM25 word matching locally against `app/docs` on your server with no LLM, no API key, and no external requests, linking to the section it matched. When no doc section matches, it says so instead of guessing.

### Polls: `@poll`

Start a poll in any channel via **+ → Poll** next to the composer or by typing `/poll`:

1. Enter a question (under 200 characters) and 2 to 10 options (under 80 characters each; drag handles or use arrow keys to reorder).
2. Choose **Allow multiple answers** and **Anonymous** (anonymous polls never send voter names to clients).
3. Pick a duration (**1 hour**, **1 day**, **1 week**, or **None**) and choose **Send**.

Tap any option on the poll card to vote, change, or retract your vote. Select **View votes** for the full breakdown, or close the poll early from its **⋯** menu (poll creator, channel owner, or admin). Only one poll can be open per channel at a time.

You can also create or control polls by text:

```text
@poll Lunch? pizza, sushi, salad
@poll pizza or sushi?
@poll Lunch? pizza, sushi for 1h
@poll Lunch? pizza, sushi named
```

Typed polls default to anonymous and close after one week unless you specify `for 30m` / `for 2h` / `for 1d` (1 minute to 30 days) or `named`. Vote privately in Slirc with `@poll 2` or `/poll 2`, post results with `@poll results`, or close with `@poll close`. From an IRC client, `@poll` renders plain text lines and `/msg poll #channel 2` votes privately.
