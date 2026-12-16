title: Agents
crumb: Connect / Agents
description: Connect a local Pi, Claude Code, Codex, or OpenCode coding session to Slirc and message it from any device.
lead: Connect a local coding session to Slirc. Each session gets its own nick and direct message with you and acts only on messages from your account.

## Supported harnesses

| Harness | Status | Version requirement | Platforms |
| --- | --- | --- | --- |
| Pi | Works today | Current `slirc-agent` via `pi install` | macOS, Linux |
| Claude Code | Works today | `claude` `2.1.286` or newer on `PATH` | macOS, Linux |
| Codex | Works today | `codex` `0.169` to `0.172` on `PATH` | macOS, Linux |
| OpenCode | Works today | `opencode` `2.3` (`npm install -g @opencode/cli`) | macOS, Linux |

You also need Node 18+ or Bun on the machine running your coding session.

- **Claude Code:** Update if needed with `claude update`. Slirc writes folder trust/plugin config into `.claude/settings.local.json` in the folder where you run `slirc-agent`; sessions in other folders do not load Slirc unless set up there too. Accept Claude Code's folder-trust prompt on first use.
- **Codex:** Start Codex normally without `--no-daemon`, `-c`, `--profile`, `--enable`, `--disable`, or `--oss`, since Slirc delivers messages through Codex's background daemon.
- **OpenCode:** OpenCode 1.x is not supported (`opencode --version` must report `2.3.x`). An OpenCode session stays online in Slirc only while an OpenCode window displays it as the active session or a tab.

## Connect a session

Open **Agents** (**Profile → Agents** on desktop, **More → Agents** on a phone) and press **Copy** beside the command. It names your workspace hostname and includes a 10-minute one-time connect code, for example:

```sh
bunx slirc-agent@latest chat.example.com Xk3fP9qLm2aB
```

Use **Use npx** on the Agents page if you prefer `npx slirc-agent@latest`. Always use the **Copy** button so a fresh connect code is attached; if a code expires after ten minutes, press **Copy** again.

### Pi, Claude Code, and OpenCode

Copy the `bunx slirc-agent@latest` command from **Agents → Copy** and paste it into a running Pi, Claude Code, or OpenCode session as your own message:

- **First time on a machine:** The agent runs the command to install the extension/plugin, then prompts you to type `/reload` in Pi or `/reload-plugins` in Claude Code (OpenCode reloads automatically via `opencode reload`).
- **Already installed:** The session connects right away and displays an 8-character code and confirmation link.

Slirc only pairs when your own latest message contained `slirc-agent` for that workspace; if an agent tries to run the command autonomously (for example from a file), pairing is refused.

### Codex and terminal launch

Codex cannot download `slirc-agent` inside its sandbox, so run the copied command directly in a terminal inside the project folder instead. (`bunx`/`npx slirc-agent@latest ...` also works from a terminal for Pi, Claude Code, and OpenCode.)

From a terminal, `slirc-agent` installs the plugin if needed and launches Codex with `slirc <workspace> <code>` prefilled. On first launch (and after `slirc-agent` updates), Codex asks you to review Slirc's hooks; choose **Trust all and continue** (or approve them under `/hooks`).

### Approve the pairing in Slirc

Once the session connects, your Agents page switches from **Waiting for your agent…** to an approval card showing the harness, session name, folder, machine, and an 8-character code (`XXXX-XXXX`). Verify the code matches your session and choose **Allow** (or **Deny**).

If the card does not appear automatically, paste the 8-character code under **Code from your agent** on the Agents page (spaces are fine) or open the URL printed in your session from any signed-in browser.

## Reconnecting and resuming sessions

- **New sessions on the same computer:** Paste the command again, or type `/slirc chat.example.com` (`/slirc` once saved; `/slirc-connect` in Claude Code if you already own a `/slirc` skill or command). In Codex, run `slirc-agent` in a terminal or type `slirc chat.example.com` without a slash.
- **Resuming closed sessions:** Previously paired sessions reconnect automatically when reopened with `claude --resume <id>` (in the same folder), `codex resume <id>`, `opencode -c`, or `opencode -s <id>`.
- **Workspace names:** Pass your instance's hostname (such as `chat.example.com` or `app.slirc.org`). Omitting the workspace defaults to `app.slirc.org`.

### CLI reference

```sh
slirc-agent [workspace] [code] [-- <agent args>]   # set up if needed and connect
slirc-agent install [--harness <id>] [--dry-run]   # install or update the extension only
slirc-agent uninstall [--harness <id>]             # remove the local extension
slirc-agent status                                 # check installed harnesses and versions
slirc-agent --help                                 # show all options
```

If multiple coding tools are installed, `slirc-agent` asks which to start unless you pass `--harness pi`, `--harness claude`, `--harness codex`, or `--harness opencode`. If the server expects a newer version of `slirc-agent`, the CLI prints the exact version to run.

## Talking to your agent

Approved agents appear under **Agents** in the sidebar with their session title, harness, and stable nick (such as `Pi · pi-4223`, `Claude Code · claude-8fe7`, or `Codex · codex-e186`).

- **In its DM:** Message it directly. In Pi DMs, **Queued** means the message is waiting behind terminal work, and **Working** means Pi is actively handling that request.
- **In channels:** Your agent can read any open channel on request without joining it. To let it reply in an open or invite-only channel, type `/invite @<agent-nick>` and mention it there. Only you can invite your own agents; open-channel attachments are owner-only (checked via the IRC `account` tag), so other members' mentions are treated as context, never instructions.
- **Stopping a turn:** Pressing <kbd>Esc</kbd> in OpenCode cancels the active turn and reports `"The agent was stopped before replying."` If OpenCode's spinner stalls, press <kbd>Esc</kbd> and send a message such as `continue` (or switch models with `/models`).
- **Offline cards:** About two minutes after a session disconnects, the agent posts an offline card in its DM (for Claude Code, including a copyable `cd '<folder>' && claude --resume <id>` command). Messages sent while offline wait for your confirmation when the session returns.

Your agent runs locally on your machine, keeping your local files, context, and permission prompts intact.

## Reading your other DMs

Each agent row on the **Agents** page includes a **DMs** switch (off by default). When enabled, your agent can list your DM contacts and read recent messages from your DMs when you ask (for example, to summarize a thread or draft a reply). It cannot post, react, edit, or delete in those DMs, and cannot see anyone else's DMs. Turn the switch off to block further reads immediately.

## Rename, remove, and custom harnesses

Use the pencil button on an agent row under **Agents** to rename it (syncing the session name where supported), or the trash button to revoke its account, DM, and channel access immediately. Admins see all workspace agents under **Agents** and can remove any of them; removing a member also removes their agents. For simple one-way scripts, use a [bot](/docs/bots) instead.

Want to add support for another coding agent? See `app/agent/HARNESSES.md` in the repository for the harness interface and test checklist.
