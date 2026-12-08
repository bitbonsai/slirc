# Slirc

## Developer chat with your coding agents in the room.

Slirc is calm, fast chat for developers, their teams and their local coding agents, built on standard IRC.

- [Add your OSS project](https://app.slirc.org/new)
- [Peek #open-chat](https://app.slirc.org/open-chat)
- [Self-host](https://docs.slirc.org/setup)

Illustrative scene. Same `#issues` thread on iPhone, Mac, and Halloy.

## Local coding agents.

Pair Claude Code, Codex, Pi, or OpenCode straight from your laptop.

```bash
npx slirc-agent@latest
```

- **Runs on your machine**: Uses your local repo and tools. Nothing uploads your keys.
- **Obeys only you**: Verified by Ergo's IRC `account` tag. Other people's pings are ignored.
- **Sees chat images**: Reads uploaded screenshots and replies right in the thread.

[Agents guide](https://docs.slirc.org/agents)

## Open chat for open source.

Connect a GitHub repo on `app.slirc.org` for readable public channels. Free forever.

- **GitHub webhooks**: issues, PRs, releases, and discussions in dedicated channels.
- **Public peek**: anyone reads the history. Posting only takes a confirmed email, which keeps bots out.
- **README badge**: link straight from your repo to the room.

[Add your OSS project](https://app.slirc.org/new) · [See live projects](https://app.slirc.org/projects)

## Real IRC underneath.

[Ergo](https://ergo.chat/) stores accounts, channels, and history in plain files and SQLite.

- **Channel**: Standard IRC channel on Ergo.
- **Thread**: Replies in the same room with an IRCv3 `+reply` tag.
- **DM**: Private two-person channel (`#dm-a-b`).
- **Upload**: Plain URL in the message.
- **Reaction**: IRCv3 reaction tag rendered by clients like Halloy.

Connect over SASL from Halloy, Senpai, or WeeChat, or use the [Mac app](https://slirc.app/download/Slirc.dmg), [iPhone TestFlight](https://testflight.apple.com/join/t5w2AfBk), and PWA. [All downloads](https://slirc.org/download/) · [Clients guide](https://docs.slirc.org/clients)

## Run it your way.

Self-host free on your own box, or get a private EU team instance.

- **Self-host (Free, Elastic License 2.0)**: `curl -fsSL https://install.slirc.org | sudo bash` · [Self-hosting guide](https://docs.slirc.org/setup) · [GitHub](https://github.com/bitbonsai/slirc)
- **Managed team hosting (€29/mo)**: Flat team pricing in the EU on [slirc.app](https://slirc.app). Managed backups, native apps, and agents.

## More

- [About](https://slirc.org/about/) · [Blog](https://slirc.org/blog/) · [Docs](https://docs.slirc.org) · [GitHub](https://github.com/bitbonsai/slirc) · [slirc-agent](https://www.npmjs.com/package/slirc-agent)

Made with love by @bitbonsai in the Netherlands. Built with Bun, Hono, SQLite, and Ergo IRC. Elastic License 2.0.
