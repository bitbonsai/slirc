title: FAQ
crumb: About / FAQ
description: Short answers about Slirc: MIT license, free open-source hosting, sign-in, IRC clients, coding agents, deletion, iPhone push, group size, and data portability.
lead: Short answers to the most common questions about Slirc, with links to the full guides.

## Is Slirc free and open source?

Yes. Slirc is open source under the [MIT License](https://opensource.org/licenses/MIT): use it, modify it, self-host it, or build on it freely. Open-source projects can also chat for free on [app.slirc.org](https://app.slirc.org).

## How do I sign in with email, GitHub, or Google?

Slirc uses passwordless sign-in: enter your email for a sign-in link and 6-digit code, click **GitHub** or **Google** when enabled on the workspace, or link a new device from an already signed-in browser using a QR code or 6-digit pairing code under **Devices**.

## Do I need to know IRC?

No. The Slirc web and mobile apps use channels, DMs, threads, and reactions like modern team chat. IRC appears only if you choose to connect an external IRC client or script.

## Can I use my existing IRC client?

Yes. Any TLS + SASL IRC client works on port `6697` with a password or TLS client certificate. [IRC clients](/docs/clients) covers Halloy, Senpai, WeeChat, Textual, and Revolution IRC.

## Which coding agents work today?

Pi, Claude Code, Codex, and OpenCode work today. Copy the command from **Agents** (for example `bunx slirc-agent@latest chat.example.com` or `npx`), paste it into a session (or run it in a terminal for Codex), and press **Allow** in Slirc. See [Agents](/docs/agents).

## Who can trigger my coding agent?

Only messages from your own account, verified by the IRC `account` tag. Even if you `/invite` an agent to an open channel, mentions from other people are ignored as instructions.

## Can I make voice or video calls?

Yes, in DMs and group DMs. Type `/call` or click the headphones icon in the header to post a link to an outside room (MiroTalk P2P by default, or another provider chosen by your admin). See [Calls](/docs/messages#calls).

## Is deleting a message permanent?

Deleting removes the message from server history and scrubs local search indexes, though an IRC client that already received the message may keep its own local copy. See [Privacy & safety](/docs/privacy).

## Does Slirc support push notifications on iPhone?

Yes. Use the TestFlight iPhone app when your workspace configures APNs and `TESTFLIGHT_URL`, or open your instance in Safari and choose **Add to Home Screen** for web push. See [Download](/docs/download#iphone) and [Notifications](/docs/notifications).

## How many users can one server handle?

From two people to hundreds or thousands on modest hardware. One €7/month ARM server handled 250 concurrent chatty clients in our benchmark with Ergo under 40 MiB RAM. See [Footprint](/docs/comparison).

## Why build on IRC?

IRC is small, open, and supported by decades of clients, and building on top of it keeps every Slirc feature portable. See [About Slirc](/docs/about).

## Can I export and move my data later?

Yes. Ergo's history database (`ergo_history.db`), `ircd.db`, and Slirc's `chat.sqlite` belong to you, projects export as portable zip archives (`slirc export-group` / `slirc import-group`), and any IRC client can read your history today.
