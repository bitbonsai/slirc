title: Threads
crumb: Guides / Threads
description: Slirc threads: start a focused conversation from any message with rich formatting and media, while keeping replies in the channel as IRCv3 +reply messages.
lead: Reply to any message in a side panel without cluttering the channel. Replies travel as standard IRCv3 +reply messages, so ordinary IRC clients still read them in place.

## Start and reply in a thread

1. Hover a message on desktop and choose **Reply in thread** from **⋮** (or right-click the message), touch and hold on a phone, select a message with <kbd>↑</kbd> and press <kbd>T</kbd>, or type `/threads [reply]` in the composer to branch from the latest message.
2. A thread panel opens beside the conversation on desktop, or full-screen on a phone, showing the opening message and its replies.
3. Type your reply and press <kbd>Enter</kbd> on desktop (or the send button). By default, replies stay inside the thread panel. Check **Also send to #channel** (or the DM name) before sending to post a copy to the main conversation too.
4. Press <kbd>Esc</kbd> or close the panel to return to the main view.

Messages with replies show a reply count underneath; select it to reopen the thread.

## Thread composer and message actions

The thread composer shares the same rich editor as the main composer:

- **Multiline auto-grow and formatting:** Press <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line (and automatic list continuation). Markdown previews live as you type, and <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>B</kbd> (bold), <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>I</kbd> (italic), <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>C</kbd> (inline code), and pasting URLs over selected text all work inside threads. Inside an open code fence, <kbd>Enter</kbd> adds a line and <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd> sends.
- **Mentions:** Type `@` to mention members in the conversation.
- **Relative timestamps:** Thread messages show `HH:MM` for today, `Yesterday HH:MM` for yesterday, and `Mon D HH:MM` (with the year when earlier) for older replies.
- **Message actions:** Every reply and the opening message support reactions, **Edit**, **Remind me**, **Copy text**, **Copy link**, **Report**, and **Delete** via **⋮**, right-click, or long-press. On desktop, the thread panel header also includes **⋮** for the opening message.

### Upload images and videos in threads

Choose **+** in the thread composer, paste an image, or drag and drop up to 10 JPEG/PNG/WebP photos (under 12 MB each) or MP4/MOV/WebM videos (under 30 MB each) into the thread composer.

## Sidebar threads list

The **Threads** section in the sidebar and on phone **Home** lists threads you started or replied to, ordered by newest activity, with unread reply counts. It shows the three most recent threads with a toggle to expand the rest. Leaving a channel removes its threads from your list.

## How threads map to IRC

A thread reply is an ordinary message in the parent channel or DM carrying a `+reply=<msgid>` IRCv3 tag that references the opening message's `msgid`. There is no separate channel to join or sync. IRC clients that implement `+reply` group replies under the opening message; clients that do not still display them in the channel timeline.
