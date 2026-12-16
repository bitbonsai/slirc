title: Notifications
crumb: Guides / Notifications
description: Turn Slirc notifications on or off from Preferences, and manage unread counts and per-device mutes.
lead: Slirc notifies you about messages in your channels and DMs in the browser, the Mac app, and the iPhone app.

## Turn notifications on

- **Desktop:** Click your profile card at the bottom of the sidebar, select **Preferences**, and choose **Change** beside **Notifications**.
- **Phone:** Open **More → Profile → Preferences**, then choose **Change** beside **Notifications**.

Opening **Preferences** does not trigger a browser prompt; Slirc requests permission only when you toggle **Notifications** on.

### Platform requirements

- **Browsers:** Requires HTTPS and web push support. If notifications were previously blocked, re-enable them in your browser's site settings, then reopen **Preferences**. On Windows and Linux, keeping notifications active with the window closed requires the browser to allow background apps (see [Download](/docs/download#start-at-login-and-desktop-notifications)).
- **iPhone web app:** Add Slirc to your Home Screen from Safari and open it from the Home Screen icon before turning notifications on. Safari sends web push only to Home Screen apps.
- **iPhone native app:** Uses Apple Push Notification service (APNs) and delivers alerts even when the app is closed, provided the workspace is configured for iPhone push (`Preferences` tells you if it isn't). If you denied permission initially, enable Slirc under **Settings → Notifications** on iPhone.
- **Mac app:** Delivers notifications via macOS Notification Center while the app is open, including when behind other windows. If denied initially, enable Slirc under **System Settings → Notifications**. Clicking a notification switches directly to that conversation and workspace.

## Turn notifications off

Choose **Change** beside **Notifications** in **Preferences** to disable push notifications. Turning notifications off disables push across every browser subscribed to your account. Turning them back on subscribes the current device and restores message alerts for your account.

Notifications are sent only for channels and DMs you belong to, never for your own messages. Multiline messages collapse into a single notification.

Reminders from `@remind` or **Remind me** always arrive in your DM with `remind`. When Slirc is open on another conversation, a fired reminder also pins a sticky toast with **Open** (or the message link, such as **View in #general**) and **Dismiss**.

## Unread counts

Channels, DMs, and threads display unread badges until you view them. Read positions sync across your devices when supported by the server; otherwise each device tracks its own read state.

## Mute a conversation

Open a channel or DM menu (<kbd>⋮</kbd>) and choose **Mute** to dim its row and hide its unread counts (including its threads) on the current device.

- **Per-device:** Muting on your phone does not mute your laptop.
- **Visual only:** Muting hides unread indicators in navigation; use **Preferences → Notifications** to disable push alerts.
- **Defaults:** On public instances, `#open-chat` and `#help` start muted.
