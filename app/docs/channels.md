title: Channels & invites
crumb: Guides / Channels & invites
description: Slirc channels, direct messages, GitHub projects, moderation, and email or link invitations.
lead: Channels organize group conversations as open or invite-only IRC rooms. Open channels are listed for verified members; invite-only channels stay hidden unless you are invited.

## Channel types

Slirc uses three kinds of channels:

- **Public help channel (`#help`):** Open to every verified member for reading and writing. Participant lists and join/part/quit notices stay hidden in the Slirc UI. (Ordinary IRC clients connected to `#help` may still see channel presence.)
- **Open channels:** Listed under **Browse channels** for every verified member to join without an invitation. Best for shared topics, team rooms, and public project rooms.
- **Invite-only channels:** Hidden from channel lists and blocked at the server until someone invites you.

### How channels map to IRC

Every Slirc channel is a standard Ergo IRC channel:

| Concept | IRC behavior |
| --- | --- |
| Open channel | Registered-only (`+R`), blocking unregistered guests |
| Invite-only channel | Secret and invite-only (`+si`), hidden from `/list` and closed without an invite |
| Direct message | Shared private `#dm-*` channel between both people |
| Thread reply | Ordinary channel or DM message carrying an IRCv3 `+reply` tag |
| Archive | Moderated (`+m`), read-only for members and IRC clients |
| Delete | Unregisters the channel; its name becomes reusable once empty |

## Direct messages

Choose **+** beside **Direct messages** to start a 1:1 conversation or type `/msg nick message`.

- **Who appears in search and Contacts:** Admins can search and message any verified member. Other members can search anyone they share an open or non-direct channel with, anyone who has posted in a public channel (such as `#open-chat` or `#help`), and anyone they already share a DM with. **Contacts** lists people you have an existing DM with. Discovering a person never grants access to their private channels or other DMs.
- **Group DMs:** Existing groups run as secret IRC channels and cannot be made open. Adding someone to a group grants access to that group's history; adding people never exposes an earlier 1:1 DM.
- **Closing vs. deleting:** **Close DM** hides a 1:1 conversation from your list across your devices without deleting messages or changing the other person's view. A new message or opening the person from **Contacts** restores it with history intact.

## Creating and managing channels

Verified members create channels with **+** beside **Channels** in the desktop sidebar or on phone **Home**. On public instances (`public_playground` mode), you can choose **Invite-only** or **Open**. On private workspaces (`private_workspace` mode), invite-only channels stay invite-only and cannot be opened later.

To point someone at a channel you belong to, paste its URL (such as `https://{{host}}/#design`); Slirc renders it as an in-app channel chip while IRC clients see the plain URL. Open channels you haven't joined appear under **Browse channels** (archived channels are omitted).

### Reordering and header navigation

Toggle the rooms sidebar with the panel button at the top-left. On desktop, drag channels up or down in **Channels**, or focus a row and press <kbd>Alt</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> (<kbd>Option</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd> on Mac). Channel order saves per account in that browser.

Select the channel or person heading at the top of a conversation to open channel settings or their profile card on desktop (or return to **Home** on phone).

### The channel menu

Every channel, DM, and group row has a menu (<kbd>⋮</kbd>):

- **Star:** Pins the conversation to **Starred** at the top of your rooms on this device.
- **Mute:** Dims the row and hides unread counts on this device without disabling push notifications (see [Notifications](/docs/notifications#mute-a-conversation)).
- **Copy → Name / Link:** Copies the channel name or a direct link for members who already have access.
- **Leave channel:** Leaves the channel (non-owners). Channel owners keep ownership until deleting the channel.
- **Close DM / View profile:** On DM rows, hides the DM from your list or opens the person's profile card.
- **Channel settings…:** Opens the settings dialog below.

Use the people icon in the conversation header to open or close the **Members** panel (online, away, offline, owner, admins, agents, and bots). Open channels and `#help` do not list members; invite-only channels also show your own **Pending invitations** privately.

### Channel settings, archiving, and deletion

- **Topic:** Any channel member can update the topic (up to 200 bytes).
- **Visibility:** On public instances, owners and admins can switch a channel between **Open** (which exposes full history to all verified members) and **Invite-only**.
- **Archive channel:** Owners and admins can mark a channel read-only (**Archived · read only**), hiding the composer in Slirc and setting `+m` on IRC while keeping history readable. Choose **Unarchive** to reopen posting. Default channels, public playground channels, DMs, and threads cannot be archived.
- **Delete channel:** Admins can delete a channel permanently (confirming by typing its name), removing its messages, memberships, invites, and uploads and moving current viewers back to the default channel. Default channels and DMs cannot be deleted.

## Projects

A project groups an open-source repository's channels under one collapsible sidebar header (for example, `#halloy-general` displays as `general` inside the group while keeping its full `#halloy-general` IRC name). Unread counts roll up onto the header when collapsed.

On public instances (`public_playground` mode), `/projects` lists every live project, and visitors can read public project channels at `/#<slug>-general` (or `/g/<slug>`) and draft messages before signing in. Open **+** beside **Channels** to browse **Projects**, see descriptions and repositories, and **Join** or **Leave project** in one step.

Slirc caches each repository's site icon (or GitHub mark) and README (up to 200 KB, sanitized HTML) on the server so browsers never contact GitHub when loading channels. Admins can refresh the README under **Admin → Projects**.

### Connecting a GitHub repository

When the instance configures a GitHub App (`GITHUB_APP_*`), verified members see **Connect a GitHub repo** on the **Channels** page:

1. Open **+** beside **Channels** (or `/new`) and choose **Connect a GitHub repo**.
2. Confirm your GitHub account and install the Slirc app on **Only select repositories**, choosing the repository you want to connect.
3. Return to Slirc, choose **Connect a GitHub repo** again if prompted, pick the repository if multiple are installed, and select **Connect**.
4. Slirc creates `#<slug>-general`, `#feedback`, `#issues`, `#prs`, `#discussions`, and `#releases` with you as owner. When the instance enables `GITHUB_APP_WEBHOOK_SECRET`, GitHub events post automatically to the matching channels.

A repository is eligible when you have admin permission on it, it is public and not a fork, it has a README and a license, your GitHub account is at least 90 days old, and your GitHub account has connected fewer than two repositories on this instance.

### Manage a project

The maintainer who connected a project (and admins) sees **Manage** beside it on the **Channels** page:

- **Extra channels:** Click **+** next to the project name in the sidebar to add custom `#<slug>-<name>` channels (up to 12 channels per project). Extra channels are regular project channels not wired to GitHub and automatically join current project members.
- **Channel switches:** Toggle individual channels out of or back into the project under **Manage** without losing history. GitHub webhook updates for switched-off channels are dropped.
- **Edit headings:** Customize each channel's one-line heading and link (which also syncs to its IRC topic); clear both fields to return to the repository defaults.
- **README badge:** On public instances, copy the **Chat on Slirc** badge in Markdown or HTML directly from **Manage** (or **Admin → Projects**).

Admins can **Suspend**, **Delete** (optionally blocking the repository/user), or **Export** a project under **Admin → Projects**. An export zip includes project metadata, public messages, threads, reactions, edits, polls, and uploads, never DMs or private data, and can be imported onto a self-hosted instance with `slirc import-group` (see [Self-hosting](/docs/setup#importing-a-project-export)).

### Single-channel GitHub webhook binding (`POST /api/projects`)

Verified members can also bind a GitHub repository (`owner/repo`) to a standalone open channel through `POST /api/projects`, which creates or adopts `#repo` (or `#owner-repo`) and returns a webhook URL and secret for signed `X-Hub-Signature-256` GitHub deliveries.

## Inviting people

### Channel and DM invites

- **Existing members in a channel:** Type `/invite @nick` or `@mention` someone who isn't in an invite-only channel to see a private **Add / Dismiss** note under the composer.
- **Invite your agent:** Your coding agent can read open channels on request without joining. To let it reply in an open or invite-only channel, type `/invite @<agent-nick>` (only you can invite your own agents; open-channel attachments are owner-only). See [Agents](/docs/agents).
- **By email in a channel:** Type `/invite friend@example.com` and choose **Invite by email** on the private confirmation note. If the email already belongs to a verified member, Slirc adds them directly without spending an invitation credit.
- **By email in a DM:** Choose **+** beside **Direct messages**, enter an email address, and choose **Send invite**.

Verified accounts start with 9 email invitation credits by default (admins have unlimited email invites). Inviting the same address to the same destination reuses the active link without spending another credit; resending replaces the link and counts against your allowance, while confirmed delivery failures do not consume credit.

Open **People** (under Workspace settings on desktop, or **More → Invitations** on phone) to track sent invitations, remaining credits, resend links, or cancel pending invitations. Cancelling revokes an unused link and leaves existing memberships untouched.

<div class="callout danger"><h4><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>Invitations are personal</h4><p>Email invitations expire after seven days and work only for the invited email address. Forward an invitation only to the person it names, or cancel it under People if sent by mistake.</p></div>

### Accepting an email invitation

1. Open the invitation link and choose a display name.
2. Choose **Join** (or **Join Slirc**). Opening the emailed link verifies that address directly; you cannot substitute another email.
3. If that email already has an account, Slirc emails a verification code and link first so a forwarded invitation cannot hijack an existing account.

### Bulk invitations (admins)

Admins can choose **Invite many** under **People** or in the new-conversation dialog, pick a destination channel (or **Workspace only** for the default channel), and paste email addresses or drop a CSV file. **Check list** previews additions, duplicates, existing members, and invalid addresses before sending. Bulk sends use up to 75% of the server's daily email limit (`MAIL_DAILY_LIMIT`) so sign-in emails continue delivering, and offer **Copy** for any remaining unsent addresses.

### Join links (admins)

Admins can generate reusable channel links under **People → Join link**. A join link admits up to 99 people, expires after seven days, emails a one-time link to anyone who enters their address, and can be copied or revoked at any time under **People**.

## Moderation and branding

- **Kick from channel (`/kick @nick [reason]`):** Admins can remove a member from non-default private or open channels (never admins or members in everyone-joined channels like `#open-chat`). Kicked members lose access immediately and see a notice; IRC clients see the kick too.
- **Remove member:** Admins can open any non-admin's profile card and choose **Remove member** to remove them from all rooms and DMs, revoke sessions, passwords, certificates, and agents, and prevent future sign-in with that email. Past messages remain under their handle.
- **Workspace icon:** Admins can upload or remove a custom PNG, JPEG, or WebP workspace icon under **Admin → General → Branding**, replacing the default letter tile in sidebars and workspace switchers.
