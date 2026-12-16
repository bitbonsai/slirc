title: Run your own Slirc
crumb: Connect / Self-hosting
description: Self-host Slirc on Linux with the one-command Docker installer, automatic HTTPS, nightly updates, or rootless Podman Quadlet and Compose.
lead: Self-host Slirc on a Linux server with one command. Three containers run on a private bridge network: Caddy handles HTTPS, Bun serves the app, and Ergo runs IRC underneath.

<video class="doc-video" src="/media/self-host-install.mp4" poster="/media/self-host-install-poster.png" width="1236" height="870" controls muted playsinline preload="metadata" aria-label="Installing Slirc on a fresh Debian 12 server with curl -fsSL https://install.slirc.org | sudo bash"></video>

Slirc is open source under the [MIT License](https://opensource.org/licenses/MIT), so you can self-host, modify, and run it freely for any team or community.

## Quick install (Docker Compose)

### Prerequisites

- A Linux server (`x86_64` or `arm64`); 2 vCPU and 4 GB RAM runs comfortably with headroom (see [Footprint](/docs/comparison) for smaller tiers).
- A domain with an `A` or `AAAA` DNS record pointing to the server and ports `80` and `443` reachable from the internet.
- Optional API keys (all skippable during setup and easy to add later with `slirc env`): [Resend](https://resend.com/) for sign-in and invite emails, [GIPHY](https://developers.giphy.com/) for `/giphy` search, and GitHub/Google OAuth credentials for one-click sign-in. `@help` and `@remind` require no API key or model.

### Run the installer

SSH into your server and run:

```bash
curl -fsSL https://install.slirc.org | sudo bash
```

You can also inspect or run `install.sh` straight from GitHub (`https://raw.githubusercontent.com/bitbonsai/slirc/main/install.sh`).

The installer installs Docker Engine and the Compose plugin if missing, asks four prompts, generates secrets and configuration, pulls `ghcr.io/bitbonsai/slirc:latest`, `ghcr.io/bitbonsai/slirc-ergo:v2.19.1`, and `caddy:2-alpine`, starts the stack, and enables nightly updates:

1. **Domain:** Verifies DNS resolution (warns if unresolved, with an option to continue).
2. **Owner email and nickname:** Creates the initial admin account.
3. **Workspace mode and default channel:** Choose `private_workspace` (invite-only `#general`, default) or `public_playground` (visitors can read your default public channel such as `#general` or `#feedback` and sign up).
4. **Integrations, direct IRC, and updates:** Optionally enter Resend (`RESEND_API_KEY` + `RESEND_FROM`) and GIPHY (`GIPHY_API_KEY`), decide whether to publish IRC TLS port `6697` publicly (default loopback only), and keep nightly updates enabled (default yes).

Re-running the installer is safe: existing keys, databases, `app.env`, and `ergo.yaml` are preserved.

### Installed layout

- `/opt/slirc/`: `compose.yaml`, `.env`, `app.env` (mode `0600`), `Caddyfile`, `ergo.yaml` (mode `0600`), and `ergo.motd`.
- `/var/lib/slirc/`: SQLite database and uploads (`app/`), Ergo account and history databases (`ergo/`), Caddy certificates (`caddy/`), and backup archives (`backups/`).
- `/var/lib/slirc-keys/irc-key`: 32 random bytes (mode `0600`) used to derive every IRC password via HMAC. Stored outside `/var/lib/slirc` so database backups never include IRC credentials. Save a copy in your password manager once, and never rotate it while users exist.
- `/usr/local/bin/slirc`: management CLI (`deploy/selfhost/slirc`).
- `slirc-update.timer` (systemd, or `/etc/cron.daily/slirc-auto-update`): nightly image check around `03:30`.

### First sign-in

- **With Resend configured:** Open `https://yourdomain`, enter your owner email, and sign in with the 6-digit code or email link.
- **Without Resend:** Run `slirc login-link` on the server to print a one-time 15-minute sign-in link for the owner account. Later, run `slirc env` to uncomment `RESEND_API_KEY` and `RESEND_FROM` and recreate the app container.

The owner account is an admin and can create channels and invite people. In `private_workspace` mode, members join only by invitation (or OAuth if they already have an account). In `public_playground` mode, visitors can read your default public channel and sign up while daily email stays under `MAIL_DAILY_LIMIT` (default `100`, with `SIGNUP_DOMAIN_LIMIT` defaulting to `30` signups per domain per hour).

### Nightly updates and rollbacks

With nightly updates enabled, `slirc update --auto` checks once every 24 hours:

- Unchanged image digests restart nothing.
- When only `slirc` updates, `slirc update` recreates only the `slirc` container (`--no-deps`), keeping Ergo connected so IRC sessions stay live while Caddy retries in-flight HTTP requests for up to 20 seconds.
- `slirc update` polls `/healthz` for 60 seconds and automatically rolls back to the previous healthy image ID if health checks fail, then prunes dangling layers after a clean update.

Manage automatic updates anytime:

```bash
slirc auto-update status
slirc auto-update off
slirc auto-update on
```

### Day-to-day management

`slirc` re-execs with `sudo` when run as a non-root user so `0600` files under `/opt/slirc` stay protected:

```bash
slirc status                      # containers, /healthz, version, updates, and paths
slirc logs [service]              # follow logs (slirc, ergo, caddy, or all)
slirc restart [service|--all]     # restart app without dropping Ergo
slirc update                      # pull images, recreate changed services, rollback on failure
slirc auto-update [on|off|status] # inspect or toggle nightly updates
slirc backup [dest]               # consistent SQLite tar.gz backup (excludes irc-key)
slirc env [--compose]             # edit app.env (or .env with --compose) and recreate
slirc login-link [nick]           # mint a one-time 15-minute sign-in link on the server
slirc export-group <slug>         # write a project export zip (same as Admin -> Projects -> Export)
slirc import-group <zip>          # load a project export from another Slirc (stops Ergo briefly)
slirc import-discord [file.json]  # stage and import DiscordChatExporter JSON (stops Ergo briefly)
slirc sync-certs                  # sync Caddy's TLS cert to Ergo (for public :6697)
slirc uninstall                   # stop and remove Slirc (prompts before deleting data)
```

`slirc backup` takes transactionally consistent snapshots of `chat.sqlite` and `ergo_history.db`, checks them with `PRAGMA integrity_check`, includes `ircd.db`, avatars, and config, and omits `/var/lib/slirc-keys/irc-key`. Copy backup archives off the server regularly.

To restore on a fresh host: place your saved `irc-key` at `/var/lib/slirc-keys/irc-key` (mode `0600`), stop any running containers, extract `config/*` to `/opt/slirc/`, `app/*` to `/var/lib/slirc/app/`, and `ergo/*` to `/var/lib/slirc/ergo/`, delete any leftover `-wal` or `-shm` files, and start the stack with `docker compose --project-directory /opt/slirc -f /opt/slirc/compose.yaml up -d`.

If direct IRC TLS (`:6697`) is enabled, the installer sets `SLIRC_IRC_HOST` in `app.env` and adds `/etc/cron.daily/slirc-sync-certs` so renewed Let's Encrypt certificates reload into Ergo via `SIGHUP` without dropping connections. To enable `:6697` later, set `ERGO_TLS_BIND=0.0.0.0` via `slirc env --compose`, uncomment `SLIRC_IRC_HOST` via `slirc env`, open TCP port `6697` in your firewall, and run `slirc sync-certs`.

### Non-interactive and scripted installs

Pass flags (or matching `SLIRC_*` variables) for unattended installations:

```bash
curl -fsSL https://install.slirc.org | sudo bash -s -- \
  --non-interactive \
  --domain chat.example.com \
  --owner-email you@example.com \
  --owner-nick you \
  --mode public \
  --channel feedback \
  --resend-api-key re_... \
  --resend-from 'Slirc <slirc@chat.example.com>' \
  --giphy-api-key ...
```

Useful flags include `--expose-irc`, `--no-auto-update`, `--skip-dns-check`, `--subnet <cidr>`, and `--dry-run`. Run `bash install.sh --help` for the full flag list.

## Exporting and importing history

### Exporting a project

`slirc export-group <slug>` produces the same zip archive as **Admin → Projects → Export** without a browser (default destination `/var/lib/slirc/backups/`, mode `0600`, never overwriting an existing file). On manual setups, run inside the app container:

```bash
bun scripts/export-group.ts <slug> --out <path>
```

### Importing a project export

To move an exported project onto your own server, back up first and run:

```bash
slirc backup
slirc import-group halloy-export-2026-11-29.zip
```

Channels, public threads, original timestamps, reactions, edits, polls, and uploads import with original author nicks (accounts are not imported, so members sign in again on the target instance):

- By default, channel names strip the project prefix (`#halloy-general` becomes `#general`). Pass `--keep-names` to keep the prefix and project grouping, and `--owner <nick>` to assign ownership to someone other than the server owner.
- Existing open channels are reused; existing invite-only channels halt the import unless renamed or imported with `--keep-names`.
- Writing old history directly to `ergo_history.db` stops Ergo briefly and saves `ergo_history.db.before-import` in `/var/lib/slirc/ergo/`. Re-running with the same zip is idempotent.

On manual Podman/Compose setups, run both phases separately and never run step 2 while Ergo is running:

```bash
# 1. With the stack running, inside the app container:
bun scripts/import-group.ts channels /data/import/group.zip --owner <nick>
# 2. With Ergo stopped and Ergo's data mounted at /ergo:
bun scripts/import-group.ts history /import/group.zip --history-db /ergo/ergo_history.db --ergo-stopped
```

### Importing Discord history

Export a channel as JSON with [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter), create the destination channel in Slirc, and run `slirc import-discord`:

```bash
slirc import-discord general.json --channel '#general'
```

Messages preserve original authors (mapped to valid IRC nicks), timestamps, newlines, and replies; attachment URLs stay as links (Discord does not export reactions, embeds, pins, or edits). Re-running is idempotent.

On manual setups, validate (`doctor`) while running, then `apply` while Ergo is stopped:

```bash
bun scripts/import-discord.ts doctor /data/import/general.json --channel '#general'
bun scripts/import-discord.ts apply /data/import/general.json --channel '#general' \
  --history-db /ergo/ergo_history.db --ergo-stopped
```

Admins can also validate and stage JSON files via HTTP (`POST /api/admin/discord-import/doctor` and `POST /api/admin/discord-import` with `X-Slirc-Admin: 1`) and drain queued files with `bun scripts/import-discord.ts drain --history-db /ergo/ergo_history.db --ergo-stopped` (or `slirc import-discord` with no arguments).

## Optional environment variables

Edit `/opt/slirc/app.env` with `slirc env` (or `~/.config/slirc/env` in manual setups). Recreate the app container after edits (`slirc env` handles this automatically).

### Core and integrations

- `GIPHY_API_KEY`: enables `/giphy` search.
- `SLIRC_HELPERS`: comma-separated helpers to run (`help,remind,poll` when unset; `SLIRC_HELPERS_ENABLED=false` disables all helpers; unknown names abort startup).
- `SLIRC_AGENTS_ENABLED=false`: disables coding-agent pairing on the instance.
- `OPEN_CHAT_ROOM`: public channel visible to signed-out visitors in `public_playground` mode (default `#open-chat`).
- `SLIRC_BRAND`: brand lockup override (`app` for the solid blue mark; `org` or unset for the default gradient Slirc mark).
- `SLIRC_EMOJI_BUDGET_BYTES`: total custom emoji storage cap in bytes (default `104857600`, 100 MB; 50 emoji additions per member per 24 hours).
- `TESTFLIGHT_URL`: public iPhone TestFlight link (`https://testflight.apple.com/join/<code>`) shown to verified members under **More** and **Devices**.
- `MAIL_DAILY_WARN` (default `80`) and `MAIL_DAILY_LIMIT` (default `100`): daily Resend threshold warning and hard cap (bulk invites stop at 75% of `MAIL_DAILY_LIMIT`). Inspect counts with `bun scripts/mail-count.ts` inside the app container.

### GitHub and Google OAuth sign-in

Optional. When configured, the web sign-in modal shows **GitHub** and **Google** buttons alongside **Continue with email**. Callback URLs use `APP_ORIGIN` (`https://{{host}}/auth/oauth/github/callback` and `https://{{host}}/auth/oauth/google/callback`):

- `SLIRC_GITHUB_OAUTH_CLIENT_ID` and `SLIRC_GITHUB_OAUTH_CLIENT_SECRET` (if unset, Slirc falls back to `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`).
- `SLIRC_GOOGLE_OAUTH_CLIENT_ID` and `SLIRC_GOOGLE_OAUTH_CLIENT_SECRET`.

In `private_workspace` mode, OAuth signs in existing or previously invited accounts only; in `public_playground` mode, OAuth also creates new accounts.

### GitHub app for projects

Optional. Setting all three variables enables **Connect a GitHub repo** on the Channels page (see [Connecting a GitHub repository](/docs/channels#connecting-a-github-repository)):

Register a GitHub App with read-only **Metadata**, **Issues**, **Pull requests**, **Discussions**, and **Contents** repository permissions and **Request user authorization (OAuth) during installation** turned on:

- **Callback URL:** `https://{{host}}/api/github/callback` (built from `APP_ORIGIN`, so one GitHub App can list multiple instances).
- **Webhook URL (optional):** `https://{{host}}/api/github/app-webhook` subscribed to `issues`, `pull_request`, `discussion`, and `release`.

Set in `app.env`:

- `GITHUB_APP_SLUG`: slug from `github.com/apps/your-slug`.
- `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`: read once during connection to verify your GitHub user; user tokens are not stored.
- `GITHUB_APP_WEBHOOK_SECRET`: verifies incoming GitHub App webhooks (returns `404` when unset).

## History retention

The supplied `ergo.yaml` sets `history.restrictions.expire-time: 0s`, keeping persistent history until explicitly deleted. Existing instances must update their mounted `ergo.yaml` in place and send Ergo `SIGHUP` to reload it (disabling expiry does not restore previously purged history). Monitor disk usage and maintain regular backups.

## Advanced setup: rootless Podman (Quadlet and Compose)

If you prefer rootless Podman, host-level Caddy, and source deployments pushed from your workstation with `just`, the repository maintains both Compose definitions (`deploy/`) and rootless Podman Quadlet support in `scripts/deploy-app.py` and `scripts/just/deploy.just`.

### Prerequisites

- A Linux server with [rootless Podman](https://podman.io/docs/installation), [`podman-compose`](https://github.com/containers/podman-compose), [Git](https://git-scm.com/), [just](https://just.systems/), and host [Caddy](https://caddyserver.com/docs/install). The [Ergo](https://ergo.chat/) image `ghcr.io/bitbonsai/slirc-ergo:v2.19.1` is multi-arch (`amd64` + `arm64`).
- Git and `just` on your workstation (`just deploy` pushes a clean committed tree and runs tests before deploying).

### 1. Clone and configure `justfile`

```bash
git clone https://github.com/bitbonsai/slirc
cd slirc
```

Set the SSH host, remote checkout path, container/volume names, and config directory in `justfile`.

### 2. Server config and IRC key

Keep secrets outside git in `~/.config/slirc` (mode `0700`), with `env` and `ergo.yaml` at mode `0600`:

```bash
ssh yourserver
mkdir -p ~/.config/slirc && chmod 700 ~/.config/slirc
```

Create `~/.config/slirc/env`:

```bash
APP_HOST=app.yourdomain
APP_ORIGIN=https://app.yourdomain
OWNER_NICK=yournick
ERGO_OPER_USER=slirc-org
ERGO_OPER_PASS=another-long-random-password
SLIRC_MODE=private_workspace
IRC_CHANNEL=#general
OPEN_CHANNELS=
SLIRC_TRUSTED_PROXIES=10.89.0.14
RESEND_API_KEY=re_...
RESEND_FROM=Slirc <slirc@yourdomain>
VAPID_CONTACT=mailto:you@example.com
```

Create the 32-byte IRC HMAC key outside `~/.config/slirc` and copy it to your password manager:

```bash
mkdir -p ~/.config/slirc-keys/org && chmod 700 ~/.config/slirc-keys
openssl rand -out ~/.config/slirc-keys/org/irc-key 32 && chmod 600 ~/.config/slirc-keys/org/irc-key
```

Copy `ergo/ergo.example.yaml` to `~/.config/slirc/ergo.yaml`, set `network.name` and `server.name` to your domain, keep `channels.operator-only-creation: true` and `ip-limits.exempted` covering `10.0.0.0/8`, and generate the oper password hash:

```bash
scp ergo/ergo.example.yaml yourserver:~/.config/slirc/ergo.yaml
podman run --rm -it ghcr.io/bitbonsai/slirc-ergo:v2.19.1 ergo genpasswd
```

### 3. Host Caddy

Copy `caddy/example.caddy` to your Caddy config and point it at loopback port `9010` (browsers connect to IRC through `/irc`, so Ergo needs no WebSocket listener):

```caddyfile
app.yourdomain {
	handle {
		reverse_proxy 127.0.0.1:9010 {
			lb_try_duration 20s
			header_up X-Forwarded-For {client_ip}
		}
	}
}
```

### 4. Bootstrap with Compose or manage with Quadlet

From your workstation with a clean tree, bootstrap the two-container rootless Compose stack (`deploy/ergo.compose.yaml` + `deploy/app.compose.yaml` + `deploy/app.fixed-ip.compose.yaml`, pinning `SLIRC_APP_IP` so `SLIRC_TRUSTED_PROXIES` stays fixed):

```bash
just bootstrap
just status
just logs app
```

If you run the containers under **rootless Podman Quadlet** (`~/.config/containers/systemd/<app>.container` and `<ergo>.container` managed by `systemctl --user`), `just deploy` and `just deploy-ergo` detect the systemd Quadlet unit automatically:

- `just deploy` builds the local image, validates `direct-readiness.ts` migrations while the old app container is stopped, rewrites `Image=` in `<app>.container` (and updates `slirc.commit` when present), runs `systemctl --user daemon-reload`, and starts `<app>.service` without restarting Ergo.
- `just deploy-ergo` pulls the pinned Ergo image from `deploy/ergo.compose.yaml`, updates `<ergo>.container` when using Quadlet, and restarts Ergo without touching the app container.

Day-to-day commands from your workstation:

```bash
just deploy          # run tests, build image, verify migrations, upgrade app without dropping Ergo
just deploy-ergo     # upgrade Ergo without restarting the app
just deploy-docs     # push and verify generated docs
just logs ergo
```

Before manual upgrades, rehearse SQLite migrations against a backup snapshot:

```bash
cd app
bun scripts/rehearse-migration.ts /private/backups/app.sqlite
```

## Troubleshooting

- **"Reconnecting..." after a burst of joins:** Add the container bridge subnet to `ip-limits.exempted` in `ergo.yaml` and reload Ergo with `SIGHUP`.
- **`owner credentials are missing` on start:** `OWNER_NICK` (and matching account config) is missing or invalid in `env`.
- **`IRC key file /run/slirc-irc-key is missing` on start:** Restore or create the 32-byte key at `/var/lib/slirc-keys/irc-key` (or `SLIRC_IRC_KEY_PATH`).
- **Sign-in emails never arrive:** Confirm `RESEND_FROM` uses a verified Resend domain and inspect `slirc logs slirc` (or `just logs app`). Use `slirc login-link` on the host for immediate owner sign-in.
- **Caddy cannot issue TLS certificates:** Confirm DNS `A`/`AAAA` records match your server and TCP ports `80` and `443` are open, then check `slirc logs caddy`.
- **Ergo logs `read ircd.yaml: is a directory`:** `ergo.yaml` did not exist before container creation so the bind mount created a directory. Remove the directory, copy `ergo.yaml` into place, and recreate Ergo.
