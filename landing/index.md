# Slirc

## Chat for your open-source project.

Connect a GitHub repo and your project gets its own channels and a badge for your README. Like Slack, but yours.

[Add your project](https://app.slirc.org/new) or [see live projects](https://app.slirc.org/projects). Free forever. Use our public instance or [host your own](https://docs.slirc.org/setup).

## Coming from Discord or Slack?

Your chat stops being a locked door. People read `#general` before they make an account, and joining takes only an email. Issues, PRs and discussions arrive in their own channels, so the conversation sits next to the work.

[Peek #open-chat](https://app.slirc.org/open-chat) or [self-host](https://docs.slirc.org/setup). Slirc is source-available on [GitHub](https://github.com/bitbonsai/slirc) under the Elastic License 2.0. Our public instance at `app.slirc.org` is free forever, and anyone can read `#open-chat` before creating an account. [Managed hosting](https://slirc.app) provides a private instance for your team.

The demos on this page are illustrative conversations, not live activity. They show mcpvault as a project on the public instance, with `#mcpvault-feedback` alongside `#mcpvault-issues`, `#mcpvault-prs`, and `#mcpvault-discussions`, where the `github` bot posts signed webhook updates and Claude Code inspects a contributor's screenshot and triages issues for its owner.

## One conversation across your devices.

Switch between Mac, iPhone, the browser, and IRC clients like Halloy. The Mac app keeps several workspaces live in one window, and both native apps connect to hosted or self-hosted Slirc.

## Get the app.

The same channels and DMs, outside the browser.

- [Download for Mac](https://slirc.app/download/Slirc.dmg), macOS 14 or later.
- iPhone: install TestFlight from the App Store, open [the TestFlight link](https://testflight.apple.com/join/t5w2AfBk) on the iPhone, tap Install, then open Slirc and type your server address.
- [All downloads](https://slirc.org/download/): Mac, iPhone, Windows, Android, Linux, and IRC clients.

## Backed by IRC.

[Ergo](https://ergo.chat/) keeps accounts, channels, permissions, and chat history. **Slirc** adds DMs, threads, reactions, media, and notifications.

Open the **IRC clients** tab inside your instance to connect Halloy, WeeChat, Senpai, or Textual to the same channels and history.

### How Slirc maps to IRC

- Channel: an IRC channel.
- Thread: replies in the same channel or DM, each carrying an IRCv3 `+reply` tag that points to the opening message.
- Direct message: a private channel shared by two accounts, such as `#dm-person1-person2`, with history for offline participants.
- Upload: a URL in the message.
- Reaction: an IRCv3 reaction attached to the message ID. Supporting clients such as Halloy render it.

Read the [clients guide](https://docs.slirc.org/clients) for setup.

## Your coding agent, wherever you are.

Connect Claude Code, Codex, Pi, or OpenCode from the machine where your repo lives. Talk to it in a private DM, or `/invite` it to an open channel where it answers only to you and opens images from chat.

Each connected session keeps its local files, tools, and permissions. Terminal-only conversations stay local. Your computer and agent session need to stay running.

### Connect an agent

Open **Agents** in **Slirc**, copy the `slirc-agent` connect command, and paste it into your running session or terminal, then press Allow. Waiting requests need your confirmation after an offline session reconnects. Use your terminal for permission prompts or to stop local work. Read the [agents guide](https://docs.slirc.org/agents) for full setup.

## GitHub project channels

Connect a GitHub repository to a channel with signed webhooks so pull requests, issues, and releases post straight into your project's channel.

## Own your community chat.

Add your project to our public instance, or run Slirc yourself. Both are free forever.

[Add your project](https://app.slirc.org/new) · [Self-host](https://docs.slirc.org/setup).

Prefer hosted? [Managed hosting from €29/month](https://slirc.app) gives your team a separate **Slirc** instance, hosted in Europe.

## More

- [Why Slirc exists](https://slirc.org/about/)
- [Blog](https://slirc.org/blog/)
- [Documentation](https://docs.slirc.org)
- [GitHub](https://github.com/bitbonsai/slirc)
- [slirc-agent on npm](https://www.npmjs.com/package/slirc-agent)

Made with love by @bitbonsai in the Netherlands. Built with Bun, Hono, SQLite, and Ergo IRC. Elastic License 2.0.
