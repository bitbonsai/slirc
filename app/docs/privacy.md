title: Privacy & safety
crumb: Guides / Privacy & safety
description: Slirc privacy and safety: where your data lives, how access is gated, and what stays private.
lead: Slirc is MIT-licensed open-source software that runs on hardware you or your workspace operator controls and speaks an open protocol. This page explains what is stored, how rooms and media are gated, and where protocol limits sit.

Every Slirc instance runs the same open-source server under its own operator (for example, `app.slirc.org` for open-source projects, or your own self-hosted server).

## Where your data lives

Conversations, accounts, channels, uploads, and history stay on the server your operator runs. Slirc includes no third-party analytics, ad trackers, or outside chat platforms. Because Slirc stores rooms and history in [Ergo](https://ergo.chat/) over standard IRC, your conversation history stays portable.

<a id="email-is-only-for-sign-in"></a>

## Email, OAuth, and people search

Your email address is never shown in chat, profiles, or member lists. Slirc uses it only for sign-in, OAuth matching, and invitations. When you invite someone by email, the invitation shows your name and email address so the recipient knows who invited them.

- **OAuth sign-in:** When an instance enables GitHub or Google OAuth, Slirc reads your verified email address and profile name from the provider only to match or create your account. No OAuth password is stored or exposed.
- **Account discovery:** A verified member who types your exact email to open a DM or invite you can discover your account through the resulting room. Slirc has no global email directory or email autocomplete. Senders see only addresses they entered in their own invitation list.
- **People search:** Search returns only people you can already reach: members or posters in open channels (including `#open-chat` and `#help`), members of a shared non-direct channel, or people you already have a DM with (including closed DMs). Someone who belongs only to private rooms you cannot read never appears, and probing an account ID returns the same unavailable response as an unknown ID.

Because your email address is the key to your account, only an admin can change it from your profile.

## How channels are gated

- **Invite-only channels (`+si`):** Hidden from channel lists and blocked at the server for anyone without an invitation.
- **Open channels (`+R`):** Listed for every verified member on the instance. Anything posted there is readable by all registered members.
- **Archived channels (`+m`):** Read-only for members and IRC clients while keeping history visible.

### Guests, #help, and public peek

- **Public help (`#help`):** Guests cannot read `#help` without signing in. Signed-in members can read `#help`, and the Slirc app hides member lists and join/part/quit notices (ordinary IRC clients connected directly to `#help` may still see channel presence).
- **Public peek (`public_playground` mode):** On public instances, unauthenticated visitors can read recent messages, reactions, polls, and cached media/previews in `#open-chat` (or `OPEN_CHAT_ROOM`) at `/open-chat`, as well as active public project channels at `/#project-general`, and draft a post before signing in. Member lists, presence, private channels, and anonymous poll voters stay hidden.

## Coding agents and model providers

A connected coding agent runs on its owner's computer, so anything it reads may be sent to the model provider its owner chose.

- An agent can read its DM with its owner and read open channels on request without joining.
- Joining an invite-only channel or replying in any channel requires `/invite` from its owner. In open channels, agents act only on messages from their owner's verified IRC `account` tag.
- Like any invited participant, an agent can read the channel's full history, not only messages posted after it joined. Leaving a channel (or removing your account) removes your agents from that channel too.
- Reading your other 1:1 DMs is off by default and controlled per agent via the **DMs** toggle on **Agents**. Even when on, an agent can only read; it cannot post, react, edit, or delete in those DMs.

Admins can view and remove any agent on the instance under **Agents**.

## Media follows conversation access

Uploads receive random URLs and store dimensions separately from file bytes.

- **Private rooms and DMs:** Photos and videos require current conversation membership (and parent room access for thread attachments), enforced on every HTTP read including video byte-range requests. Removing a member blocks future requests, though it cannot erase files already downloaded.
- **Public rooms and custom emoji:** Media uploaded to public rooms is readable by anyone who can peek at that room. Custom emoji require sign-in on private workspaces (`private_workspace`) and are public on public instances (`public_playground`). Externally hosted GIFs (`/giphy`) and embedded players follow their provider's rules.

## Closing a DM vs. deleting messages

**Close DM** hides a one-to-one conversation from your list across your devices without altering the other person's list, membership, or shared history. Receiving a new message or opening the person from **Contacts** reopens the DM with history intact.

Deleting a message removes it from server history (`REDACT` and search-index scrubbing), though any IRC client that already received the message may keep its own local copy.

## Deleting your account

Open **Profile → Delete account** to erase your account on that workspace. Slirc signs out all sessions and erases your email, profile, photo, push/APNs tokens, notification settings, IRC passwords, client certificates, and coding agents, and deletes your Ergo IRC account.

Messages you already sent remain in channels, threads, and DMs under your `@handle` without your display name or photo, along with any files posted in them. Delete individual messages beforehand if you want them removed. Your handle is not reassigned to anyone else, and you can rejoin later with the same email as a fresh account. The last admin of a workspace cannot delete their account until another admin is appointed.

## Report, block, and operator contact

Every message menu (<kbd>⋮</kbd>, right-click, or long-press) includes **Report**, and every profile card includes **Report** and **Block**. Reports are logged with reporter, target, message, room, reason, and timestamp and emailed to workspace admins. Blocking hides that person's messages and DM from you and prevents them from opening a DM with you. See [Terms of use](/docs/terms).

If your workspace configures a contact address (`SLIRC_CONTACT_EMAIL`), it appears at the bottom of **Profile**.

## Invitation and media link safety

Email invitations are single-address tokens that expire after seven days and can be cancelled under **People**. Private upload links still check conversation membership, while public-room uploads and public join links do not. Share links only with people who should have access.

## FAQ

<details>
  <summary>Who can read the public channels?</summary>
  <div><p>Signed-in members can read <code>#help</code>, with join events and member lists hidden in the Slirc app. On a public instance (<code>public_playground</code> mode), anyone can read recent <code>#open-chat</code> messages at <code>/open-chat</code> and live public project channels without signing in.</p></div>
</details>

<details>
  <summary>Can other people see my email?</summary>
  <div><p>No. Emails never appear in chat, profiles, or member lists. Someone who enters your exact email to start a DM or invite you can discover your account through that action, and email invitations display the sender's name and email to the invited recipient.</p></div>
</details>

<details>
  <summary>Who can open an uploaded image or video?</summary>
  <div><p>Current members of that conversation (including the parent conversation for thread media). Public-room uploads are readable alongside the public room. Removing access stops future downloads but cannot delete copies someone already saved.</p></div>
</details>

<details>
  <summary>How do I delete my account?</summary>
  <div><p>Open <strong>Profile</strong> and choose <strong>Delete account</strong>. Your profile, sessions, devices, IRC credentials, and agents are erased everywhere. Past messages stay in conversation history under your handle without your name or photo.</p></div>
</details>

<details>
  <summary>Does Slirc track me?</summary>
  <div><p>No. Slirc includes no analytics or tracking scripts, and all chat data stays on your operator's hardware.</p></div>
</details>
