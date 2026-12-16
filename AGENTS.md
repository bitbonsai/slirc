# Slirc

Self-hosted chat backed by Ergo IRC. Bun + Hono bridge the browser to IRC; SQLite stores app metadata; the Alpine client uses account-scoped IndexedDB.

Small things, made well. Reuse existing code and browser features before adding machinery. Keep conversations readable in ordinary IRC clients.

## Entrypoints & build

- **Client:** `app/partials/*.html` → `app/public/index.html` and `app/styles/*.css` → `app/public/style.css` via `cd app && bun run assemble` (never edit generated outputs). TypeScript lives in `app/client/`, served minified in prod as `/client.js` (unminified per-request in dev).
- **Docs:** `app/docs/*.md` → `app/public/docs/` via `cd app && bun run docs`. Visual tokens/rules live in `design.md` and `app/docs/design.md`.
- **Agent CLI:** `app/agent/src/` → tracked `app/agent/dist/` via `cd app/agent && bun run build`. Shared server/agent types live in `app/shared/` (never import `../agent` from `app/src` — `.dockerignore` excludes `agent/` except `package.json`).
- **Local dev:** `just dev` runs `slirc2-app` + `slirc2-ergo` on loopback `:9110` (or `SLIRC_DEV_ORIGIN`), config in `.data/dev-slirc2/config/`. `just dev-seed` writes idempotent fixtures (`Ada`/`Ben`/`Eve`, `#dev-test`, `#dev-open`).
- **Troubleshooting:** read only the relevant section of [docs/agent-notes.md](docs/agent-notes.md).

## Safety boundaries

1. **No production mutation without explicit authorization** (deploy, reset, restart, volume delete, SQLite surgery). Local work never authorizes production changes.
2. **Never run bare `podman compose up` on production.** App deploys use `just deploy` (which verifies Ergo uptime via `scripts/deploy-app.py`, supporting both Compose and rootless Quadlet). Ergo restarts require explicit authorization via `just deploy-ergo`.
3. **Never commit or print secrets.** Production env/config live outside the checkout at `~/.config/slirc/env` and `ergo.yaml` (mode `0600`). IRC keys live outside backed-up config at `~/.config/slirc-keys/<instance>/irc-key`. Never print credentials or dev magic links.
4. **Never `pkill -f`** or kill PIDs by name/path; use captured spawn PIDs or verified `ss -H -ltnp` owners.
5. **Caddy is unmanaged.** Do not take over its config. Fix root-owned `/var/log/caddy/*.log` files created by `sudo caddy validate` before reloading.
6. **Use Worktrunk (`wt`)** instead of raw `git worktree`.

## High-impact gotchas

- **Test isolation:** Run `bun run test` at root (parallel runner with LPT scheduling + pure-unit batching, ~3.3s across ~143 files) or single files via `cd app && bun test test/<file>.test.ts`. Running fixture/DOM tests in one process causes false failures. After merges touching deps, run `bun install` in root, `app/`, `app/agent/`, and `native/`.
- **Deploy from Linux only:** `scripts/test-deploy-app.py` rejects macOS `/tmp` → `/private/tmp` canonical paths. `just deploy` requires a clean committed tree and passes `bun run test` + `test-deploy-app.py`.
- **No internal hostnames in tracked files:** `test/core-leak-guard.test.ts` fails on internal host/tailnet names; use `chat`/`example.com`.
- **Env reload:** Containers read env files only at creation/restart (`just deploy` or Quadlet restart). Unset `SLIRC_MODE` defaults to `private_workspace`.
- **OAuth:** `app/src/routes/oauth.ts` must build callback `redirect_uri` from `APP_ORIGIN` (not `SLIRC_ORIGIN`). `/auth/me` must return `oauth` on both authenticated and signed-out responses.
- **Asset versioning:** Never commit `bun run version` output (`assemble-html.test.ts` rejects `?v=` in `index.html`). `versionShell()` in `app/src/http/assets.ts` injects content hashes at serve time and caches shells in prod.
- **Alpine traps:**
  - `Alpine.data("x", () => client.x)` is a singleton (`client-alpine-singletons.test.ts`); secondary instances (like `threadEditor`) must be separate instances.
  - `x-show` reading only non-reactive `rs.*` won't re-run; touch a reactive `ui.*` field.
  - `:style="cond ? style : ''"` overwrites `x-show`'s `display:none`; always match the `x-show` guard (e.g. `&& !actions.panelMenu`) and return `'display:none'` when inactive.
- **CSS load order:** Higher-numbered `app/styles/*.css` files override earlier ones (e.g. `18-touch.css` overrides `13-auth.css`). Keep `/* boot:start */` and `/* boot:end */` directives in `01-boot.css`.
- **Scripts importing `app/src`:** Set `DB_PATH=/tmp/x.sqlite` outside the container (`helper-bot.ts` also needs `ERGO_OPER_USER`).
- **Help bot:** Pure BM25 search over `app/docs` (no LLM); fix wrong answers by updating the docs and running `bun run docs`.
- **Rootless Podman proxy:** Caddy reaches the app from the app container's fixed IP; pin `SLIRC_TRUSTED_PROXIES` to that address.

## Architecture & data invariants

- **Ergo is authoritative** for identity, membership, modes, reactions (IRCv3 `+draft/react`/`+draft/unreact`), and history (`expire-time: 0s`). SQLite holds app metadata, WAL `synchronous=NORMAL`, and indexed secondary lookups.
- **Private access:** Requires both SQLite `channel_members` and Ergo `+si`/`+I`. Thread access requires parent + child readability. Media/upload reads enforce current membership and `no-store`. Never weaken embed SSRF/redirect checks.
- **Deletions & history:** Empty history is not deletion evidence; Ergo doesn't replay REDACT. Keep non-content tombstones to prevent resurrection.
- **IRC passwords:** Derived via HMAC of `(account_id, irc_password_gen)` under `SLIRC_IRC_KEY_PATH` (`app/src/irc-key.ts`); never stored or returned in `/auth/me`.
- **Client state & composer:** Account-scoped IndexedDB (immutable `accountId`), Web Lock outbox owner, single parameterized `composer-editor.ts` shared by `#input` and `#reply-thread-input`. Hot render helpers (`buildReplyIndex`, `textSegments`, `reactionChips`, `fenceHtml`) are memoized.
- **UI rules:** Follow `design.md` tokens (`--text-*`, `--radius-*`, `--space-*`, `--dur-*`), Slack vocabulary (`channels`, `DMs`, `threads`), native `<dialog>` (no `alert`/`confirm`), custom blurred tooltips (no `title`), and zero extra whitespace inside `pre-wrap` message segments.

## Acceptance checklist

- Keep changes minimal and scoped; verify `git diff` before staging.
- Run `cd app && bun run assemble` after partial/style edits; `cd app && bun run docs` after doc edits; `cd app/agent && bun run build` after agent edits.
- Run targeted tests (`cd app && bun test test/<file>.test.ts`) for focused work, or root `bun run test` before deploy. Report what was verified vs unverified honestly.
