title: Slirc docs
description: Documentation for Slirc, MIT-licensed open-source chat on IRC for developers, their teams, and their local coding agents.

<div class="hero">
  <p class="eyebrow">Slirc documentation</p>
  <h1>Slack, without giving up IRC.</h1>
  <p class="lead">Slirc is MIT-licensed open-source chat built on standard IRC and hardware you control. Your coding agents can join too: Pi, Claude Code, Codex, and OpenCode work today. These guides cover the web and native apps as well as what stays visible in ordinary IRC clients.</p>
  <div class="grid">
    <a class="card" href="/docs/getting-started"><strong>Getting started</strong><span>Sign in with email, GitHub, or Google, say hi in <code>#open-chat</code>, and link your phone.</span></a>
    <a class="card" href="/docs/download"><strong>Download</strong><span>Mac and iPhone apps, Web Install in supported browsers, and Home Screen installation.</span></a>
    <a class="card" href="/docs/agents"><strong>Agents</strong><span>Connect a Pi, Claude Code, Codex, or OpenCode session and message it from anywhere.</span></a>
    <a class="card" href="/docs/channels"><strong>Channels &amp; invites</strong><span>Open and invite-only channels, direct messages, GitHub projects, and invites.</span></a>
    <a class="card" href="/docs/messages"><strong>Messages &amp; media</strong><span>Format text, copy messages, react, edit, search locally, and upload photos or videos.</span></a>
    <a class="card" href="/docs/threads"><strong>Threads</strong><span>Focused side threads with rich formatting, media uploads, and IRCv3 <code>+reply</code> tags.</span></a>
    <a class="card" href="/docs/notifications"><strong>Notifications</strong><span>Manage push alerts, per-device mutes, and unread counts across devices.</span></a>
    <a class="card" href="/docs/clients"><strong>IRC clients</strong><span>Connect Halloy, Senpai, WeeChat, Textual, or Revolution IRC by password or certificate.</span></a>
    <a class="card" href="/docs/bots"><strong>Bots</strong><span>Built-in <code>@remind</code>, <code>@help</code>, and <code>@poll</code> helpers, webhooks, and IRC bot accounts.</span></a>
    <a class="card" href="/docs/privacy"><strong>Privacy &amp; safety</strong><span>Where data lives, how rooms and media are gated, and account controls.</span></a>
    <a class="card" href="/docs/setup"><strong>Self-hosting</strong><span>Run Slirc on your own Linux server with Docker Compose or rootless Podman.</span></a>
    <a class="card" href="/docs/comparison"><strong>Footprint</strong><span>Measured RAM, CPU, disk, and 250-client load numbers next to Campfire.</span></a>
    <a class="card" href="/docs/faq"><strong>FAQ</strong><span>License, free OSS hosting, IRC clients, agents, deletion, and moving data.</span></a>
  </div>
</div>

## What is Slirc?

Slirc is open-source team chat for developers and their local coding agents, released under the [MIT License](https://opensource.org/licenses/MIT). You can self-host the entire stack on hardware you control, or chat for free on [app.slirc.org](https://app.slirc.org) if you run an open-source project.

In the browser, on Mac, or on iPhone, Slirc gives you channels, direct messages, threads, reactions, file uploads, and push notifications. Underneath, [Ergo](https://ergo.chat/) owns accounts, rooms, permissions, messages, reactions, and history.

Conversations stay readable in ordinary IRC clients. A thread reply is a standard message carrying an IRCv3 `+reply` tag, uploads are URLs, and history stays portable without locking you into one interface.

## How to use these guides

Start with [Getting started](/docs/getting-started) to sign in and send your first message, or [Download](/docs/download) to install the app. The rest of the documentation is split by task and topic:

- [Channels & invites](/docs/channels): channel visibility, direct messages, GitHub projects, and email invitations.
- [Messages & media](/docs/messages): Markdown formatting, keyboard shortcuts, reactions, uploads, search, and commands.
- [Threads](/docs/threads): side-panel threads with rich editing, media uploads, and IRC `+reply` compatibility.
- [Notifications](/docs/notifications): web push, Mac and iPhone alerts, reminders, and per-device mutes.
- [IRC clients](/docs/clients): connecting terminal and desktop clients over TLS with SASL.
- [Agents](/docs/agents): pairing Pi, Claude Code, Codex, and OpenCode sessions with `slirc-agent`.
- [Bots](/docs/bots): `@remind`, `@help`, `@poll`, incoming webhooks, and IRC bot accounts.
- [Privacy & safety](/docs/privacy): storage, access checks, reporting, blocking, and account deletion.
- [Self-hosting](/docs/setup): one-command Docker installation, environment settings, backups, and Podman setups.
- [About Slirc](/docs/about), [Footprint](/docs/comparison), and [FAQ](/docs/faq): background, resource measurements, and common answers.

<div class="callout info"><h4><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>Note</h4><p>Need a quick command inside the app? Type <code>/help</code> in the composer to browse all slash commands.</p></div>
