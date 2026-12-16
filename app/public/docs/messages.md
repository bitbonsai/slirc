title: Messages & media
crumb: Guides / Messages & media
description: Slirc messages and media: formatting, keyboard shortcuts, Copy text, reactions, editing, uploads, link previews, local search, and slash commands.
lead: Send formatted text, reactions, images, videos, and link previews. Conversations stay compact in Slirc and readable in any IRC client.

## Sending a message

Type in the composer at the bottom and press <kbd>Enter</kbd> to send, or <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line. Inside an open code fence, <kbd>Enter</kbd> adds a line and <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd> sends; sending closes an unfinished fence automatically. The placeholder always names the room or person you are writing to.

Pending states (`saving`, `queued`, and `sending`) appear in muted text with three moving dots (static when reduced motion is enabled). **Queued** means the message is waiting locally in your outbox to send, not that it failed.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| <kbd>↑</kbd> (in empty composer, desktop) | Select the newest message; move between messages with <kbd>↑</kbd> / <kbd>↓</kbd> |
| <kbd>E</kbd> / <kbd>D</kbd> / <kbd>Q</kbd> / <kbd>T</kbd> / <kbd>R</kbd> (on selected message) | Edit, delete, quote, reply in thread, or open the reaction picker |
| <kbd>Esc</kbd> or <kbd>↓</kbd> past the newest message | Return focus to the composer |
| <kbd>Alt</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> (<kbd>Option</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> on Mac) | Recall your previously sent messages in the composer as new drafts |
| <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>K</kbd> | Open Jump to… for channels, DMs, or people (match fragments like `dvt` for `dev-test`; unread rooms sort first) |
| <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Option</kbd>/<kbd>Alt</kbd> + <kbd>O</kbd> | Open the Workspaces switcher (`Option` + `Cmd` + `O` in the Mac app) |
| <kbd>/</kbd> in the composer | Open the slash command menu |

On wide screens, the far-left workspace rail lists every saved workspace. Select one to switch, choose **+** at the bottom to add one, or drag icons (or focus and press <kbd>Alt</kbd>/<kbd>Option</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd>) to reorder them.

## Direct messages

Open **+** beside **Direct messages**, type at least two characters to search by name or nick, and select a person to open the conversation. You can also enter an email address and choose **Send invite** to invite someone new (typing an email alone never sends an invitation).

Slirc provisions the private `#dm-*` pair in the background while you type, so drafts and queued messages stay in the conversation and deliver once the server confirms the room. If provisioning fails, choose **Try again** without losing your draft.

## Calls

In a DM or group DM, type `/call` (with an optional topic such as `/call standup`) or choose the headphones button in the header to start a voice or video call. The header button asks for confirmation; `/call` posts immediately.

Slirc posts one line (`Started a call: <url>`) and renders a call card with **Join**. Calls open in a separate window on an outside provider; Slirc carries no audio or video and assigns a random room name without nicks.

Admins choose the provider under **Admin → General → Calls**: MiroTalk P2P (default), Freifunk Jitsi, LiveKit Meet, Google Meet, a custom `https://` URL (`{room}` placeholder supported), or Off. An admin can also assign `/call` to a companion app. Calls are unavailable in channels and agent DMs.

## Typing indicators

While someone else is typing in the open conversation, their avatar and three dots appear above the composer. Typing status is live only, never stored in history, and clears when you send, pause, or leave the room.

## Formatting and emoji

Slirc previews a small, safe Markdown subset live in the composer and sends plain Markdown text so IRC clients read it cleanly:

| Style | Type | Result |
| --- | --- | --- |
| Bold | `**important**` or `__important__` | **important** |
| Italic | `*gentle*` or `_gentle_` | *gentle* |
| Inline code | `` `npm install` `` | `npm install` |
| Code block | Fenced with ```` ``` ```` (optional language tag) | Syntax-highlighted block |
| Link | `[label](https://…)` | Clickable link |
| Quote | `> ` at the start of a line | Quote block |
| List | `- `, `* `, `• `, or `1. ` at the start of a line | Bulleted or numbered item |

Press <kbd>Shift</kbd> + <kbd>Enter</kbd> on desktop (or Return on phone) inside a list to continue with the next bullet or number; repeat on an empty item to end the list.

Select text and press <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>B</kbd> for bold, <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>I</kbd> for italic, or <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>C</kbd> for inline code (with no selection, the shortcut wraps the word at the caret). Paste an HTTP(S) URL over selected text to create a link. Right-click or long-press a rendered link in the composer for **Go to** or **Edit**.

Type `:shortcode:` (suggestions open after two characters, such as `:cl`) for standard Unicode emoji or custom workspace emoji. Standard emoji travel as Unicode so IRC clients show them; custom emoji travel as `:shortcode:` text over IRC.

## Reactions

On desktop, hover or focus a message and click the smile button to pick a reaction, or choose **Add reaction** (smile with `+`) to search all standard and custom emoji. On a phone, touch and hold a message (or tap **⋮**) to pick from quick reactions or search emoji.

Select any existing reaction chip to add or remove yours. Hover or keyboard-focus a chip on desktop to see who reacted. IRC clients with reaction support (such as Halloy) render the same stamps.

## Editing, copying, and deleting

Open a message's menu (<kbd>⋮</kbd>) or right-click a message on desktop (right-clicking selected text or a link preserves your browser menu), or touch and hold / tap **⋮** on a phone, for message actions:

- **Edit:** Update your own message in place; edited messages show *(edited)*. Admins can also edit messages posted by the instance's bots (such as polls or update notes).
- **Reply in thread:** Open a focused [thread](/docs/threads) on that message.
- **Remind me:** Set a personal reminder quoted with a link back to the message (see [Bots](/docs/bots#reminders-remind)).
- **Report:** Send a moderation report to workspace admins (see [Terms of use](/docs/terms)).
- **Delete:** Remove your own message, or any channel/thread/shared-DM message as an admin.

### Copy message text or a link

Open the message menu (**⋮**, right-click, or long-press) and pick **Copy text** to put the message text on your clipboard, or **Copy link** to share a link to that specific message (`View in #channel`, `View thread in #channel`, or `View in DM with nick`). People without access who follow a copied link see *That message isn't available.*

Unsent composer text saves locally per conversation and appears under **Drafts** in navigation; selecting a draft restores it, and sending clears it.

<div class="callout danger"><h4><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>Deleting is not erasing</h4><p>Deleting removes the message from server history, but IRC clients that already received it may keep their own copy.</p></div>

## Images and videos

Use **+**, drag and drop, or paste to attach up to 10 JPEG, PNG, or WebP photos (under 12 MB each) or MP4, MOV, and WebM videos.

- **Photos:** The server strips embedded metadata, resizes images to at most 1600 px on the longest edge, and converts them to WebP while preserving transparency. If a caption plus multiple photo URLs exceeds one IRC message, photos split cleanly in order with the caption on the first message.
- **Videos:** In browsers with WebCodecs, the main composer compresses picked or dropped MP4 and MOV clips up to 500 MB on-device to ~720p H.264 before upload so the uploaded file is under 30 MB with metadata stripped. Otherwise (and in threads), videos must be under 30 MB directly.
- **GIFs:** Animated GIFs are sent with `/giphy <query>` rather than uploaded. Slirc displays them inline while keeping `[Giphy: …]` and the source URL readable for IRC clients.

Uploads record pixel dimensions so transcripts hold their vertical layout before images load. Use the preview toggle on a message to collapse media, or click any photo to zoom in the lightbox (<kbd>Esc</kbd> restores zoom before closing). Private uploads require current membership in the conversation (and parent room for threads). See [Privacy & safety](/docs/privacy#media-follows-conversation-access).

## Links and previews

When you paste a URL, the server fetches metadata and proxies preview thumbnails so your browser does not contact external hosts automatically. Direct image URLs render inline; oEmbed providers (YouTube, Vimeo, Spotify, SoundCloud, Bluesky, TikTok, Loom, CodePen, Figma, Apple Music, Bandcamp, Twitch, Mastodon, and PeerTube) render a thumbnail with a play button and open in a sandboxed frame when clicked (using YouTube's no-cookie host and Vimeo do-not-track). Sites requiring third-party scripts (such as X, Instagram, or Facebook) stay plain link cards, and links posted by `updates` omit preview cards.

Dismiss any preview card with **×** on that device. Public rooms show cached previews loaded by members without fetching new remote pages for anonymous visitors.

## Search

- **Current conversation (<kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>F</kbd> or header magnifying glass):** Searches messages loaded on this device. Combine words with `from:@name` or the **Images** and **Links** filters, and choose **Load older messages** to pull earlier history.
- **Everywhere (<kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd>):** Searches your device's local search index across every channel and DM you can read, supporting `in:#channel`, `in:@name`, `from:@name`, **Images**, and **Links**. Nothing is sent to the server to search. The local indexer walks back roughly six months or 50,000 messages automatically, with **Search older history** to index further back. Deleted messages are removed from the index automatically.

## Slash commands

Type `/` in the composer to pick from built-in commands (plus any companion app commands configured by your admin):

| Command | Action |
| --- | --- |
| `/help` | Browse the command list |
| `/me action` | Send an IRC action (for example, `* alice waves`) |
| `/msg nick text` | Open or send a direct message |
| `/call [topic]` | Start a [call](#calls) in a DM or group DM |
| `/threads [reply]` | Start a [thread](/docs/threads) from the latest message |
| `/giphy search` | Search GIPHY and send a GIF |
| `/whois nick` | Open a person's profile card |
| `/invite @nick` or `/invite email` | Add a member to this channel or [invite them by email](/docs/channels#inviting-people) |
| `/kick @nick [reason]` | Remove someone from a channel (admins only) |
| `/remind when text` | Set a personal reminder (delivered in your `remind` DM) |
| `/poll question? a, b` | Start a [poll](/docs/bots#polls-poll), or vote privately with `/poll 2` |
| `/mono` | Toggle message font between system and monospace on this device |
| `/reconnect` | Reconnect to IRC |
| `/leave` | Sign out on this device |
