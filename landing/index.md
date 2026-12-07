# Slirc

## Developer chat with your coding agents in the room.

Fast, IRC-backed channels for open-source projects and builders. Connect a GitHub repo for readable public channels, and pair Claude Code, Codex, Pi, or OpenCode from your laptop.

- [Add your GitHub repo](https://app.slirc.org/new)
- [Peek #open-chat](https://app.slirc.org/open-chat)
- [Self-host](https://docs.slirc.org/setup)

The demo on this page is an illustrative scene, not live activity. It shows `bitbonsai/mcpvault` on `app.slirc.org` side by side in the Slirc iPhone app (`#issues`) and Halloy IRC (`#mcpvault-issues`): a contributor drops a bug screenshot, the maintainer pings `@claude` from iPhone, the local agent inspects the screenshot and replies in thread (IRCv3 `+reply`), and Halloy receives the exact same IRC line.

## Local coding agents.

Pair Claude Code, Codex, Pi, or OpenCode from the machine where your repo lives. Your files, tools, and terminal permissions stay on your computer.

```bash
npx slirc-agent@latest
```

Open **Agents** in Slirc, copy the pairing command, paste it into your terminal or running session, and press Allow.

- **Runs on your machine**: Each connected agent uses your local checkout, git config, and CLI tools. Terminal-only conversations stay local. Permission prompts and stopping work remain in your terminal.
- **Obeys only your account**: Message your agent in a private DM, or `/invite` it to a public channel. It checks the server-verified IRC `account` tag and acts only on messages from you. Waiting requests after a disconnect require your confirmation.
- **Reads images from chat**: Contributors drop screenshots and stack traces in a channel, and your paired agent can inspect the uploaded image directly before replying in thread or opening a PR.

Read the [agents guide](https://docs.slirc.org/agents) for full setup.

## Open-source projects without a login wall.

Connect a GitHub repository on `app.slirc.org` and your project gets public channels anyone can read before making an account. Free forever.

- **GitHub wired in**: Signed webhooks stream issues, pull requests, releases, and discussions into dedicated project channels (`#general`, `#issues`, `#prs`, `#discussions`).
- **Public peek**: Contributors read live channels and history at a plain link with zero signup wall. Joining takes only an email.
- **README badge**: Add a live badge to your repository README so users land straight in the right channel.

[Add your GitHub repo](https://app.slirc.org/new) or [see live projects](https://app.slirc.org/projects).

## Real IRC underneath.

[Ergo](https://ergo.chat/) keeps accounts, channels, permissions, and history on disk as plain files and SQLite. Slirc layers DMs, threads, reactions, uploads, and push notifications on top.

### How Slirc maps to IRC

- **Channel**: A standard IRC channel on Ergo.
- **Thread**: Replies in the same channel or DM, each carrying an IRCv3 `+reply` tag that points to the opening message.
- **Direct message**: A private channel shared by two accounts (`#dm-person1-person2`), keeping history for offline participants.
- **Upload**: A plain URL in the message.
- **Reaction**: An IRCv3 reaction attached to the message ID. Supporting clients such as Halloy render it.
- **Storage**: Plain files and SQLite on your server. Inspect or back them up with standard Unix tools.

### Clients and native apps

- **IRC clients**: Open the **IRC clients** tab inside any instance for host, port, and SASL credentials to connect Halloy, Senpai, WeeChat, or Textual. Read the [clients guide](https://docs.slirc.org/clients).
- **Mac app**: [Download for Mac](https://slirc.app/download/Slirc.dmg) (macOS 14 or later, notarized). Keeps several workspaces live in one window and connects to hosted or self-hosted servers.
- **iPhone app**: Public TestFlight beta at [the TestFlight link](https://testflight.apple.com/join/t5w2AfBk). Connects to hosted or self-hosted servers.
- **Web and PWA**: Installable PWA on Windows, Linux, and Android. See [all downloads](https://slirc.org/download/).

## Run it your way.

Self-host the full stack on your own box for free, or run an isolated private team instance in Europe.

### Self-host (Free, Elastic License 2.0)

```bash
curl -fsSL https://install.slirc.org | sudo bash
```

Installs Bun, Hono, SQLite, and Ergo IRC on Linux with automatic TLS and plain files on disk. Read the [self-hosting guide](https://docs.slirc.org/setup) or browse the [source on GitHub](https://github.com/bitbonsai/slirc).

### Managed team hosting (€29/month flat, hosted in the EU)

Dedicated private instance on [slirc.app](https://slirc.app) with zero per-seat pricing, managed updates, backups, IRC client access, native Mac and iPhone apps, and local coding agents. Public open-source projects remain free forever on [app.slirc.org](https://app.slirc.org/new).

## More

- [Why Slirc exists](https://slirc.org/about/)
- [Blog](https://slirc.org/blog/)
- [Documentation](https://docs.slirc.org)
- [GitHub](https://github.com/bitbonsai/slirc)
- [slirc-agent on npm](https://www.npmjs.com/package/slirc-agent)

Made with love by @bitbonsai in the Netherlands. Built with Bun, Hono, SQLite, and Ergo IRC. Elastic License 2.0.
