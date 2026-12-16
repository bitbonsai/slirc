# Slirc troubleshooting notes

Read only the section needed for the task. Root [AGENTS.md](../AGENTS.md) owns workflow and safety boundaries. Nothing here authorizes deployment, reset, or restart.

## Operations & production

- **Local dev stack:** `scripts/just/dev.just` runs `slirc2-app`, `slirc2-ergo` (`172.30.16.0/24`), config in `.data/dev-slirc2/config/` with its own dev `irc-key` (never copy to prod). `OWNER_NICK` must be a key in `USERS_JSON`.
- **HTTPS dev proxy:** Set `SLIRC_DEV_ORIGIN=https://<host>:8443` in gitignored `.env`; an HTTP `APP_ORIGIN` behind HTTPS makes `/irc` reject Origin even when `/healthz` passes.
- **Bind mounts:** Missing host file creates a directory (`read ircd.yaml: is a directory`); fix the host file, never delete volumes. Single-file bind mounts (`ergo.yaml`) lose updates on `sed -i` inode swap — edit in place (write+truncate), then `podman kill --signal HUP <ergo>`.
- **Rootless Podman quirks:** `podman restart` can drop port forwarding while `podman port` still reports it — check listener/health and recreate the app if needed. Every browser shares the app container's IP; keep Ergo connection limits (`512`, `10.0.0.0/8` exempt) generous.
- **Ergo config & oper:** Keep `accounts.authentication-enabled: true`, `history.restrictions.expire-time: 0s`, and `NS SET ALWAYS-ON false` for oper/helpers (always-on oper causes startup loops). Env map overrides replace whole YAML maps; edit `ergo.yaml` instead. Rehash cannot change always-on defaults (requires explicit Ergo restart). HistServ deletion of others' messages requires `history` oper cap.
- **App deploys (`scripts/deploy-app.py`):** Auto-detects Compose vs Quadlet (`PODMAN_SYSTEMD_UNIT == <app>.service`). Builds and import-checks image before downtime, stops app (`systemctl --user stop` for Quadlet, `podman update --restart=no && podman stop` for Compose), verifies zero other SQLite writers + unchanged Ergo `StartedAt` during `direct-readiness.ts verify`, then switches image and starts app. On proof failure, resumes the unchanged old app automatically. Never run two app writers during verification.
- **SQLite backups:** Always use Python `sqlite3.backup()` (online WAL-safe snapshot), never raw `cp` of a live WAL DB.
- **Ergo upgrades:** Keep production on pinned multi-arch digest in `deploy/ergo.compose.yaml`. `just deploy-ergo` handles both Quadlet and Compose and asserts app `StartedAt` did not move.

## IRC, rooms & delivery

- **Channel creation:** `createChannel` must confirm ChanServ REGISTER before assuming privacy; first joiner can hold op.
- **Multiclient JOIN:** Repeated JOIN may be silent; `353` with self nick proves membership (`366` alone does not).
- **Legacy `#t-*` rooms:** Retired and reserved. Reply threads use IRCv3 `+reply` and `+slirc/broadcast=1`.
- **History:** `CHATHISTORY BETWEEN` excludes both endpoints (pad by 1ms). Ergo has no channel rename carrying history. HistServ `DELETE` removes items; QUIT IDs can span channels (may need >1 pass via `app/scripts/history-prune.ts`).
- **Multiline & reactions:** Put `+slirc/cid` on `BATCH +id draft/multiline` opener and `@batch=<id>` on inner PRIVMSGs. Reactions use TAGMSG `+draft/react`/`+draft/unreact` with event playback enabled.
- **CAP LS 302:** May span multiple lines; request caps only after the final LS line.
- **Presence:** `account_details.lastSeen == null` means connected or never connected; use `ISON` for live presence.

## Identity, helpers & media

- **Membership & `#help`:** Always update both SQLite and Ergo. `#help` uses Ergo `+M` (no guest writes) and `+u` (hidden presence); client hides its member list/count.
- **Bots:** `help` and `remind` are instance bots (`owner = NULL`, no LLM/API key). `help` uses BM25 (`searchDocs`) over `app/docs`. Ambient human bots (`nadia`, `oskar`, `lior`, daily `welcome` Giphy) stay retired.
- **Founder welcome:** Client-driven via founder's browser claiming jobs (`pending -> claimed`) and sending through the durable outbox; never spoof server-side human SASL sends.
- **Device linking:** Separate code lookup from explicit approval; bind approval to exact request. 6-digit inputs need `InputEvent.data` handling.
- **Uploads & embeds:** Uploads are SQLite blobs; stills normalize via `Bun.Image` to WebP (max 1600px / 4 MiB; raw limit 12 MiB / 50 MP). Reject GIF uploads (Giphy is separate). Private media requires current membership and `no-store`. Embeds must keep private-IP/loopback SSRF checks across redirects and DNS (`dns.lookup(..., { all: true })`).
- **Gravatar:** Misses cache 7 days; email changes invalidate cache.

## Alpine, CSS & browser traps

- **Proxies & IndexedDB:** Alpine proxies break object identity and fail IDB structured clone — serialize plain records and use revisions/counters.
- **Reactivity:** Memoized getters must read reactive sources on cache hits. `x-effect` tracks every read inside called functions — avoid reading selection index inside search-refresh effects.
- **Popups & dialogs:** `:style` overwrites `x-show`'s `display:none` if the inactive branch returns `""` — return `'display:none'`. `$refs` inside `x-if` exist only after `$nextTick`. Menus inside `backdrop-filter` panels must `x-teleport="body"` (backdrop root clips blur); Chromium blur needs low-alpha panel tint.
- **Whitespace & icons:** Keep zero extra whitespace inside `pre-wrap` message segments. Verify Lucide sprite symbol exists before adding `lucideIcon(...)`.
- **Caching & Bun dev:** Root shell and `/client.js` send `Cache-Control: no-cache`. Bun caches `tsconfig.json` paths per process — restart local app container after adding path aliases.
- **Phone / Safari PWA:** Use `apple-mobile-web-app-status-bar-style: black` (not `black-translucent`). Keyboard sizing uses `visualViewport` + `--kb`. Keep only one visible `view-transition-name`. Exclude pull-to-refresh inside `<dialog>` with non-passive `touchmove`. Plain HTTP has no SW — timeout `navigator.serviceWorker.ready`. Keep serving `/index.html` for old SW caches.
- **Landing & CDN:** Avoid `cc-*`/`cookie*`/`consent*` class names (ad-blocker triggers). Cloudflare caches `.js`/`.css` for 4h and can cache 404s. New doc pages need entries in `app/scripts/build-docs.ts` and `app/test/docs.test.ts`.
