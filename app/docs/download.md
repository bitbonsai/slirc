title: Download and install
crumb: Guides / Download and install
description: Install Slirc on Mac, iPhone, Windows, Android, or Linux, or connect an IRC client.
lead: Install the Slirc app on Mac, iPhone, Windows, Android, or Linux, or connect an IRC client. Your channels and history stay in sync across all of them.

## Mac

The Mac app lives in `desktop/` in the repository and supports macOS 14 or later. If your operator distributes a signed DMG, open it and drag Slirc to Applications.

1. Launch Slirc and enter any HTTPS Slirc instance address (`app.slirc.org` or your self-hosted domain).
2. Sign in to add the workspace. Up to six workspaces stay live in one window.
3. Switch workspaces from the left workspace rail or with **Switch Workspace…** (<kbd>Option</kbd> + <kbd>Cmd</kbd> + <kbd>O</kbd>).

The Mac app shows notifications via macOS Notification Center while it is open. Turn them on under **Preferences → Notifications** (see [Notifications](/docs/notifications)).

## iPhone

The iPhone app lives in `native/` and can be distributed through TestFlight. When your instance configures `TESTFLIGHT_URL`, signed-in members find the link under **More → Get the iPhone app** on a phone (or under **Devices** on desktop).

1. Install TestFlight from the App Store.
2. Open the TestFlight link from your instance.
3. Tap **Install**.
4. Open Slirc and enter your instance address (`app.slirc.org` or your self-hosted domain).

The iPhone app delivers push notifications even when closed if your server is configured for iPhone push. Otherwise, open your instance in Safari, tap Share, and choose **Add to Home Screen** (see [Getting started](/docs/getting-started#save-slirc-to-your-home-screen) for a video).

## Windows, Android, and Linux

Open your instance in a supported browser, sign in, and install Slirc as a standalone web app. Each workspace gets its own window and icon.

- **Web Install button (`/welcome`):** In browsers that support the Web Install API (`navigator.install`), opening `/welcome` (linked from `help`'s welcome DM) shows an **Install app** button on desktop and Android.
- **Edge (Windows/Linux/macOS):** Open the **⋯** menu, then **More tools → Apps → Install this site as an app**.
- **Chrome (Windows/Linux/macOS):** Open the **⋮** menu, then **Cast, save, and share → Install page as app**.
- **Chrome on Android:** Open the **⋮** menu, tap **Add to home screen**, then **Install**. (A Capacitor Android project also lives under `native/android/` in the repository for custom builds.)

Firefox on Linux does not support installing web apps, so Slirc runs there in a browser tab.

## Start at login and desktop notifications

To launch the installed web app when you sign in to your computer, open `chrome://apps` or `edge://apps`, right-click Slirc, and turn on start at login.

To enable notifications on Windows or Linux, open the installed Slirc window, open your profile card, go to **Preferences**, and choose **Change** beside **Notifications**. In Edge, browser tabs receive notifications only while open, whereas the installed app receives them while Edge runs in the background. In Chrome, turn on **Continue running background apps when Google Chrome is closed** under **Settings → System**.

## IRC clients

Any IRC client with TLS and SASL support can connect directly to Slirc on port `6697`. See [IRC clients](/docs/clients) for Halloy, Senpai, WeeChat, Textual, and Revolution IRC instructions.
