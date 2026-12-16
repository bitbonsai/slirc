title: Getting started
crumb: Guides / Getting started
description: Start chatting on Slirc in a couple of minutes. Sign in with email, GitHub, or Google, post in #open-chat, make a channel, and link your phone.
lead: Sign up on a public instance or open an invitation email, and start chatting in a couple of minutes on desktop or phone.

In this guide, we'll sign in, send a first message, create a channel, start a thread, and link a phone.

## Sign in on a public instance

On a public instance such as `app.slirc.org`, open `/open-chat` (or any public project page) to read recent messages right away.

1. When you're ready to post, type your message straight into the box at the bottom and press <kbd>Enter</kbd> (or choose **Send**). You can also open the **Guest** profile in the sidebar to sign in first.
2. Slirc previews your draft at the top of the sign-in dialog under **Verify to post in #open-chat**.
3. Sign in with **GitHub** or **Google** when enabled on the server, or choose **Continue with email**, enter your email and display name, and either open the link or enter the 6-digit code from the email.
4. Once verified, Slirc posts your draft to `#open-chat`. If a draft can't be sent as typed (for example, if it exceeds message length limits), Slirc puts it back into the composer with the error so you can edit it. Press <kbd>Esc</kbd> or choose **Keep reading** to cancel a pending post.

Your nick comes from your display name or OAuth profile, stripped of spaces and symbols. Staff names like `admin` are reserved. A new account on a public instance starts in `#open-chat`, `#help`, and its DM with `help` until someone invites it elsewhere. Email signups that aren't confirmed within two hours are dropped.

## Join from an invitation

1. Open the link in your invitation email.
2. Enter a display name and choose **Join Slirc** (or **Join** when a friend invited you). There is no password to set.
3. You land directly in the invited channel or DM, and `help` sends you a welcome DM with a link to your first steps (`/welcome`). Reply to `help` any time with questions about Slirc.

Your display name sets your `@handle` (nick). You can change your display name later under **Profile**, while your `@handle` stays fixed.

## Say hi

Select `#open-chat` (or your workspace's default channel) under **Channels** in the desktop sidebar or on phone **Home**. Type your message at the bottom and press <kbd>Enter</kbd> or choose **Send**.

On a phone, pull down from the top of **Home**, **More**, or a conversation to check your connection and fetch new messages. If you're offline, the pull chip tells you.

## Create a channel

1. Choose **+** next to **Channels** in the desktop sidebar or on phone **Home**.
2. Enter a channel name and pick **Invite-only** or **Open**. Invite-only channels stay hidden unless someone invites you; open channels are listed for every verified member to join. (On private workspaces, invite-only channels stay invite-only.)
3. Choose **Create channel**. You land in the new room right away.

## Invite someone or start a DM

- **Invite to a channel:** type `/invite friend@example.com` in the channel and choose **Invite by email** on the note that appears. If that person already has an account here, `/invite @nick` adds them directly.
- **Start a DM:** choose **+** next to **Direct messages**. Type a member's name to open a 1:1 DM, or enter an email address and choose **Send invite** to invite someone new. See [Channels & invites](/docs/channels) for invitation allowances and join links.

## Send text, photos, GIFs, and videos

- **Text and Markdown:** press <kbd>Enter</kbd> to send and <kbd>Shift</kbd> + <kbd>Enter</kbd> for a new line. Standard formatting such as `**bold**`, `*italic*`, `` `code` ``, and fenced blocks renders live in the composer.
- **Photos:** choose **+** beside the composer, paste from your clipboard, or drag and drop up to 10 JPEG, PNG, or WebP images (under 12 MB each).
- **GIFs:** type `/giphy` followed by a search word (for example `/giphy hello`) and pick a result.
- **Videos:** choose **+** or drop an MP4, MOV, or WebM file. Supported browsers compress large MP4 and MOV videos to ~720p before uploading so they finish under 30 MB and play inline.

See [Messages & media](/docs/messages) for every keyboard shortcut, slash command, and upload rule.

## Start a thread and react

To keep a side discussion out of the main timeline, hover a message on desktop and choose **Reply in thread** from **⋮**, select a message with <kbd>↑</kbd> and press <kbd>T</kbd>, or type `/threads` followed by your reply. Threads support multiline formatting, Markdown shortcuts, and photo/video uploads. Your active threads appear under **Threads** in the sidebar and on phone **Home**. See [Threads](/docs/threads).

To react on desktop, hover a message and click the smile button. On a phone, touch and hold (or tap **⋮**) to open quick reactions. Tap any existing reaction badge to add or remove yours.

## Change your profile picture

Click your avatar at the bottom of the desktop sidebar (or open **More → Profile** on a phone), click your current photo, and pick an image. Your new picture saves right away.

## Turn on notifications

- **On desktop:** click your profile card in the sidebar footer, select **Preferences**, and choose **Change** beside **Notifications**.
- **On a phone:** open **More → Profile → Preferences**, then choose **Change** beside **Notifications**.

Allow permission when your browser or app asks. On iPhone in Safari, save Slirc to your Home Screen first, since Safari delivers web push only to Home Screen apps. See [Notifications](/docs/notifications) for Mac and iPhone app details.

## Save Slirc to your Home Screen

Once added to your Home Screen, Slirc launches in its own window from its icon. If your browser supports the Web Install API, open the `/welcome` link from `help`'s welcome DM and select **Install app**.

### iPhone

Open Slirc in Safari, tap Share, then **Add to Home Screen**. If your server publishes a TestFlight build, signed-in members find the link under **More → Get the iPhone app** on a phone (see [Download](/docs/download#iphone)).

<video src="/media/a2hs-iphone.mp4" width="1080" height="1920" controls muted loop playsinline preload="metadata" aria-label="Adding Slirc to the Home Screen on iPhone" style="display:block;width:min(16rem,100%);height:auto;margin-inline:auto;border-radius:1rem"></video>

### Android

Open your browser menu and choose **Add to Home screen** or **Install app**.

<video src="/media/a2hs-android.mp4" width="1080" height="1920" controls muted loop playsinline preload="metadata" aria-label="Adding Slirc to the Home screen on Android" style="display:block;width:min(16rem,100%);height:auto;margin-inline:auto;border-radius:1rem"></video>

## Link your phone or another device

On a signed-in computer, choose **Add your phone** in the sidebar (or open **Profile → Devices → Show code**) to display a QR code. Point your phone's camera at the code and open the link, or choose **Scan to sign in** on the sign-in screen in the iPhone or Home Screen app. The code lasts one minute, refreshes automatically while the card stays open, and lets you sign the new device right back out if needed.

Without a camera, open **Link with another device** (**Use a code instead** on a phone) on the new device, enter the 6-digit code under **Devices** on a signed-in device, and choose **Review** then **Approve**. You can also sign in on any device with email, GitHub, or Google.

## Next steps

- Read `#open-chat` rules and data boundaries in [Privacy & safety](/docs/privacy).
- Connect a terminal or desktop client in [IRC clients](/docs/clients).
- Pair Claude Code, Pi, Codex, or OpenCode in [Agents](/docs/agents).
