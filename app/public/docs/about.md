title: About Slirc
crumb: About / Origin
description: Why Slirc exists, why it runs on Ergo IRC, and why the core platform is MIT-licensed open source.
lead: Keep the parts of Slack that help conversation, lose the weight, and put standard IRC underneath.

> Slack's interaction model on top of IRC. That was the whole idea.

## It started on a Friday

I met three friends at Lokaalhost:22. We spent a few hours comparing agentic workflows and swapping tools, and left with more energy than we arrived with.

I wanted that conversation to continue. Signal did not fit because one person wasn't on it. WhatsApp was buried in unrelated groups, tied to Meta, and easy to miss. Slack had reactions, GIFs, and threads, along with an Electron client, a short free-history window, and a per-seat subscription waiting down the road.

We all use terminals. Why not IRC?

My earliest memories of talking to people online are BBSs and IRC. IRC has survived for decades because it is simple, open, and reliable at moving messages between people. Servers once ran on hardware far weaker than a cheap VPS today.

I also tried [Campfire](https://once.com/campfire). It was closer in spirit, yet still heavier than what I wanted. I wanted the useful parts of Slack with IRC doing the real work underneath.

## Slack where useful, IRC everywhere else

The web and mobile apps handle photos, videos, link previews, reactions, notifications, direct messages, and threads. Underneath, every conversation stays standard IRC.

Open Slirc in [Halloy](https://halloy.chat), [Senpai](https://sr.ht/~taiite/senpai/), WeeChat, or another IRC client and every room still makes sense. Uploads are URLs. Thread replies carry an IRCv3 `+reply` tag, so any client can read or participate in them. Nothing depends on a private wire format.

The web app is an installable PWA built mobile-first, so saving it to a phone behaves like a native app without requiring an app store or large downloads, alongside dedicated Mac and iPhone wrappers in the repo.

### The stack

Slirc runs on Bun, Hono, Alpine.js, SQLite, and [Ergo](https://ergo.chat/). Ergo owns IRC accounts, channels, permissions, chat history, and reactions. The Bun app bridges HTTP and WebSockets (`/irc`), builds a minified browser bundle in production, and stores app metadata for profiles, invitations, uploads, push notifications, reminders, and polls.

Fewer moving pieces mean lower memory use (see [Footprint](/docs/comparison)) and less to debug when something breaks.

Slirc is open source under the [MIT License](https://opensource.org/licenses/MIT), free to self-host and modify on your own hardware, while [app.slirc.org](https://app.slirc.org) hosts open-source projects for free.

### Threads without extra channels

Threads posed the cleanest design constraint: how to separate a side discussion without inventing rooms ordinary IRC clients cannot follow.

Instead of splitting replies into hidden rooms, a Slirc thread reply stays in the same channel or DM with an IRCv3 `+reply` tag pointing to the parent message. The Slirc UI collects those replies into a side panel; IRC clients that read `+reply` group them under the parent, and older clients still display them inline in the channel timeline.

### Formatting and media

Messages support bold, italic, inline code, fenced code blocks with syntax highlighting, blockquotes, and lists. Photos upload from the composer and threads (converted to WebP), videos compress on-device in supported browsers, `/giphy` posts inline GIFs, and links get server-fetched previews or sandboxed oEmbed players. Outside Slirc, everything renders cleanly as plain text and URLs.

## Channels, access, and honest deletion

In `private_workspace` mode, members join only by invitation. On public instances (`public_playground` mode), anyone can read `#open-chat` at `/open-chat` or public project rooms, draft a message right away, and sign in with email, GitHub, or Google to post it. Invite-only channels (`+si`) stay hidden until someone invites you, enforced by Ergo.

Messages can be edited and deleted in Slirc. Deleting removes a message from server history (`REDACT`) and scrubs the local search index, though IRC clients that already received it may keep their own copy. Slirc states that trade-off plainly instead of pretending distributed chat can erase someone else's logs.

## Why `slirc.org`

I chose `slirc.org` because Slirc belongs in the open-source commons under the MIT License. Host it on your own hardware, own your data, inspect the code, and contribute fixes back. Open-source projects can chat on `app.slirc.org` for free without setting up a server first, and move their exported history to their own box whenever they choose.

The first working prototype took a couple of days. Writing code was the fast part. The real work is deciding what belongs in the product, what keeps making sense over plain IRC, and what to leave out.
