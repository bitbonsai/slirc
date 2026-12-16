title: IRC clients
crumb: Connect / IRC clients
description: Supported IRC clients for Slirc, how app features map to IRC, and how to connect with a password or TLS client certificate.
lead: Slirc runs on standard IRC underneath, so you can connect any TLS + SASL IRC client alongside or instead of the web and mobile apps.

## Supported clients

| Client | Platforms | Interface | Source | Good fit for |
| --- | --- | --- | --- | --- |
| [Senpai](https://sr.ht/~taiite/senpai/) | Linux, macOS | terminal | open | Focused keyboard-driven IRC |
| [Halloy](https://halloy.chat/) | Linux, macOS, Windows | desktop | open | Modern cross-platform GUI |
| [Textual](https://www.codeux.com/textual/) | macOS, iOS | native | commercial | Native Apple desktop and mobile IRC |
| [Revolution IRC](https://github.com/MCMrARM/revolution-irc) | Android | native | open | Lightweight Android IRC |
| [WeeChat](https://weechat.org/) | Linux, macOS, BSD | terminal | open | Scripting and customization |

All listed clients authenticate over SASL. History replay and inline media support vary by client.

## How Slirc features appear in IRC

- **Channels and DMs:** Slirc channels are standard IRC rooms. Direct messages appear as private `#dm-*` channels so offline messages persist reliably.
- **Threads:** Thread replies stay in the same channel or DM with an IRCv3 `+reply=<msgid>` tag; no extra channel is created.
- **Media and previews:** Uploaded photos, videos, and `/giphy` results appear as readable URLs (with `[Giphy: …]` labels for GIFs).
- **Edits and reactions:** Delivered with IRCv3 metadata (`+draft/edit`, `+draft/react`, `+draft/unreact`). Clients such as Halloy render reaction badges inline.
- **Invitations:** Accepted invites grant standard channel membership, so `/list`, auto-join, and `CHATHISTORY` work normally.
- **Topics:** Channel topics sync bidirectionally with IRC topics.

## Connect an IRC client

<div class="config-builder" data-irc-config>
  <label><span>Nick</span><input type="text" value="yournick" maxlength="32" autocomplete="nickname" data-irc-nick /></label>
  <label><span>Server name</span><input type="text" value="slirc" maxlength="32" spellcheck="false" data-irc-server /></label>
  <small>Server name is the local label in your IRC client. The connection still goes to {{host}}.</small>
</div>

The configuration blocks below update live as you type (values stay in your browser). Inside the app, **IRC clients** generates workspace-specific server names (such as `slirc-yourteam`) for Halloy and WeeChat so multiple workspaces do not collide.

### Connect with a password

1. Open **Profile → IRC clients** on desktop (**Account → IRC clients** in the settings sidebar) or **More → Profile → IRC clients** on phone.
2. Choose **Use a password** and enter a client label (for example, `Halloy on MacBook`).
3. Save the generated password immediately; it is shown once.
4. Copy the generated block for your client.

Clients connect to `{{host}}` on port `6697` with TLS and SASL PLAIN. Adding or removing a password device, or choosing **New password**, rotates your account's shared IRC password, so existing password clients must update to the newest password before reconnecting.

#### Halloy (`config.toml`)

```toml
[servers.{{server}}]
server = "{{host}}"
port = 6697
use_tls = true
nickname = "{{nick}}"
username = "{{nick}}"

[servers.{{server}}.sasl.plain]
username = "{{nick}}"
password = "the password Slirc showed you"
```

#### Local development endpoint

A local development stack (`just dev`) advertises its own loopback endpoint (such as `127.0.0.1:6797`) with a self-signed certificate. Loopback addresses work only on the machine running the stack. For local dev only, the in-app Halloy snippet includes `dangerously_accept_invalid_certs = true` with a warning comment; never copy that option into production configs. Other clients need their own certificate trust setup to connect to a local dev stack.

#### Quiet server events in Halloy

To hide join, part, quit, mode, and kick noise in Halloy for this server only:

```toml
[buffer.server_messages.change_mode]
exclude = { servers = ["{{server}}"] }

[buffer.server_messages.join]
exclude = { servers = ["{{server}}"] }

[buffer.server_messages.part]
exclude = { servers = ["{{server}}"] }

[buffer.server_messages.quit]
exclude = { servers = ["{{server}}"] }

[buffer.server_messages.kick]
exclude = { servers = ["{{server}}"] }
```

### Connect with a certificate

Client certificates use SASL EXTERNAL and give each device its own independent credential: revoking one certificate never disconnects other clients.

Generate an ECDSA P-256 key and self-signed certificate:

```sh
nick={{nick}}; server={{server}}; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=$nick" -keyout "$server-$nick.key" -out "$server-$nick.crt" && cat "$server-$nick.key" "$server-$nick.crt" > "$server-$nick.pem" && chmod 600 "$server-$nick.key" "$server-$nick.pem" && openssl x509 -in "$server-$nick.crt" -noout -fingerprint -sha256
```

Keep `.key` and `.pem` private. Open **IRC clients → Use a certificate**, enter a label, and paste the SHA-256 fingerprint printed by OpenSSL.

#### Halloy (`config.toml`)

```toml
[servers.{{server}}]
server = "{{host}}"
port = 6697
use_tls = true
nickname = "{{nick}}"
username = "{{nick}}"

[servers.{{server}}.sasl.external]
cert = "/path/to/{{server}}-{{nick}}.crt"
key = "/path/to/{{server}}-{{nick}}.key"
```

#### WeeChat

Copy the `.pem` file to WeeChat's `tls` directory, then run:

```text
/server add {{server}} {{host}}/6697 -tls
/set irc.server.{{server}}.nicks "{{nick}}"
/set irc.server.{{server}}.tls_cert "%h/tls/{{server}}-{{nick}}.pem"
/set irc.server.{{server}}.sasl_mechanism external
/connect {{server}}
```

Older WeeChat versions use `-ssl` and `ssl_cert` instead of `-tls` and `tls_cert`.

#### Textual

Export a PKCS #12 bundle, import it into macOS Keychain (or iOS profile management), select the identity certificate in Textual's server settings, and choose **SASL EXTERNAL**:

```sh
openssl pkcs12 -export -inkey {{server}}-{{nick}}.key -in {{server}}-{{nick}}.crt -out {{server}}-{{nick}}.p12
```

Older Textual versions without SASL EXTERNAL should use password authentication.

#### Senpai

Senpai supports SASL PLAIN only and ignores client-certificate paths. Use **Use a password** in Slirc for Senpai.

<div class="callout info"><h4><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>Web credentials vs. IRC credentials</h4><p>Never paste a magic-link URL or OAuth credential into an IRC client. Magic links and OAuth sign you in to the web app; IRC clients authenticate with a password or client certificate from <strong>IRC clients</strong>.</p></div>
