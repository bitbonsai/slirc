/* Slirc landing demo. One scripted conversation rendered in lockstep across
   Slirc on iPhone, Slirc for Mac, and Halloy IRC. No dependencies. */
(() => {
  "use strict";

  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ROOM = "issues";
  const TOPIC = "Obsidian MCP server · bug reports and triage";
  const UPLOAD = "https://app.slirc.org/uploads/Qk3pXz9vL2mN8rT1wY5aBc?type=image";
  const PHOTO = "/img/mcpvault-crlf.svg";
  const VIEWER = "bitbonsai";
  // On IRC a project's channels carry its slug: #mcpvault-issues.
  const WIRE = "mcpvault-issues";
  const GROUP = { slug: "mcpvault", name: "mcpvault", icon: "/img/ui/mcpvault.svg" };
  const PLACEHOLDER = "Message #issues";

  const PEOPLE = {
    bitbonsai: { avatar: "/img/mauricio.png", name: "Wolff", sub: "@bitbonsai", admin: true },
    lewis: { avatar: "/img/lewis.jpg", name: "Lewis", sub: "@lewis" },
    ricardo: { avatar: "/img/ricardo.jpg", name: "Ricardo", sub: "@ricardo" },
    claude: { kind: "agent", name: "claude", avatar: "/img/ui/claude.svg", sub: "macbook" },
    github: { kind: "bot", name: "github", avatar: "/img/ui/github.svg", sub: "Bot" },
  };

  // Same hash as app.js nickColor(), so demo colours match the live app.
  const COLORS = ["#f5c2e7", "#cba6f7", "#eba0ac", "#fab387", "#f9e2af", "#a6e3a1", "#94e2d5", "#89dceb", "#74c7ec", "#89b4fa", "#b4befe"];
  const nickColor = (nick) => {
    const hash = [...nick.toLowerCase()].reduce((v, c) => (Math.imul(31, v) + c.charCodeAt(0)) | 0, 0);
    return COLORS[(hash >>> 0) % COLORS.length];
  };

  const t = (v) => ({ t: "text", v });
  const code = (v) => ({ t: "code", v });
  const mention = (v) => ({ t: "mention", v });
  const link = (v, label = v) => ({ t: "link", v, label });

  // Already in #issues when the visitor arrives: contributor dropped a bug screenshot.
  const SEED = [
    {
      type: "msg",
      id: "m1",
      nick: "lewis",
      time: "09:12",
      segs: [
        t("Frontmatter tags come back empty on Windows notes, opened "),
        link("https://github.com/bitbonsai/mcpvault/issues/285", "#285"),
      ],
      photo: true,
    },
  ];

  // The synchronized conversation, in ms from start.
  const SCRIPT = [
    { at: 900, type: "react", id: "m1", emoji: "👀", by: "ricardo" },
    { at: 1800, type: "typing", text: "@claude check #285 and the screenshot" },
    {
      at: 4100,
      type: "msg",
      id: "m2",
      nick: "bitbonsai",
      time: "09:14",
      segs: [mention("@claude"), t(" check #285 and the screenshot")],
    },
    { at: 4600, type: "status", id: "m2", label: "Queued" },
    { at: 5600, type: "status", id: "m2", label: "Working" },
    { at: 8400, type: "status", id: "m2", label: "" },
    {
      at: 8400,
      type: "msg",
      id: "m3",
      nick: "claude",
      time: "09:15",
      replyTo: "m1",
      replyLabel: "Thread on #285",
      segs: [code("frontmatter.ts:18"), t(" splits on \\n only, fails on CRLF notes. Open a PR?")],
    },
    { at: 8400, type: "thread", id: "m1", count: 1, by: ["claude"] },
    { at: 10000, type: "react", id: "m3", emoji: "🔥", by: "bitbonsai" },
    { at: 11200, type: "typing", text: "yes, open the PR" },
    {
      at: 12700,
      type: "msg",
      id: "m4",
      nick: "bitbonsai",
      time: "09:15",
      replyTo: "m1",
      replyLabel: "Thread on #285",
      segs: [t("yes, open the PR")],
    },
    { at: 12700, type: "thread", id: "m1", count: 2, by: ["claude", "bitbonsai"] },
    {
      at: 15000,
      type: "msg",
      id: "m5",
      nick: "github",
      time: "09:16",
      segs: [
        t("PR #286 opened: handle CRLF frontmatter "),
        link("https://github.com/bitbonsai/mcpvault/pull/286", "#286"),
      ],
    },
    { at: 15000, type: "unread", room: "prs", count: 1 },
    { at: 16400, type: "react", id: "m5", emoji: "🙌", by: "lewis" },
    { at: 21500, type: "end" },
  ];

  const el = (tag, cls, html) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  };

  const slide = (list, d) => {
    if (REDUCED || !(d > 0) || list.classList.contains("fading")) return;
    const current = parseFloat(getComputedStyle(list).translate.split(" ")[1]) || 0;
    list.style.transition = "none";
    list.style.translate = `0 ${current + d}px`;
    void list.offsetHeight;
    list.style.transition = "";
    list.style.translate = "";
  };

  const grow = (list, change) => {
    const before = list.offsetHeight;
    change();
    slide(list, list.offsetHeight - before);
  };

  const svg = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    thread: svg('<path d="M20 4v7a4 4 0 0 1-4 4H4"/><path d="m9 10-5 5 5 5"/>'),
    back: svg('<path d="m15 18-6-6 6-6"/>'),
    right: svg('<path d="m9 6 6 6-6 6"/>'),
    admin: '<svg class="admin-badge" viewBox="0 0 24 24" role="img" aria-label="Administrator"><path d="M16.051 12.616a1 1 0 0 1 1.909.024l.737 1.452a1 1 0 0 0 .737.535l1.634.256a1 1 0 0 1 .588 1.806l-1.172 1.168a1 1 0 0 0-.282.866l.259 1.613a1 1 0 0 1-1.541 1.134l-1.465-.75a1 1 0 0 0-.912 0l-1.465.75a1 1 0 0 1-1.539-1.133l.258-1.613a1 1 0 0 0-.282-.866l-1.156-1.153a1 1 0 0 1 .572-1.822l1.633-.256a1 1 0 0 0 .737-.535z"/><path d="M8 15H7a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/></svg>',
  };
  const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function avatar(nick, cls) {
    const p = PEOPLE[nick] || {};
    const wrap = el("span", cls);
    if (p.avatar) {
      const img = el("img");
      img.src = p.avatar;
      img.alt = "";
      wrap.append(img);
    }
    const fallback = el("span", null, nick.slice(0, 1).toUpperCase());
    fallback.style.cssText = `background: ${nickColor(nick)}; color: #11111b`;
    if (p.avatar) fallback.hidden = true;
    wrap.append(fallback);
    return wrap;
  }

  function segsHtml(segs) {
    return segs.map((s) => {
      if (s.t === "code") return `<span class="body-seg"><code>${escape(s.v)}</code></span>`;
      if (s.t === "mention") {
        const who = PEOPLE[s.v.slice(1)];
        if (who?.kind === "agent") {
          return `<span class="body-seg"><button type="button" class="mention agent-mention"><img class="agent-mention-mark" src="${who.avatar}" alt="">${escape(who.name || s.v.slice(1))}</button></span>`;
        }
        return `<span class="body-seg"><button type="button" class="mention">${escape(s.v)}</button></span>`;
      }
      if (s.t === "link") {
        return `<span class="body-seg"><a class="message-link" href="${escape(s.v)}" target="_blank" rel="noopener noreferrer">${s.label === s.v ? escape(s.label) : `<strong>${escape(s.label)}</strong>`}</a></span>`;
      }
      return `<span class="body-seg"><span>${escape(s.v)}</span></span>`;
    }).join("");
  }

  function photoNode() {
    const details = el("details", "image-preview");
    details.open = true;
    details.innerHTML = `<summary aria-label="Toggle image"><svg class="image-chevron" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></summary>`;
    const img = el("img");
    img.alt = "Screenshot of Daily/2026-11-24.md showing CRLF line endings and empty frontmatter tags";
    img.src = PHOTO;
    img.addEventListener("error", () => img.replaceWith(el("div", "demo-photo")));
    details.append(img);
    return details;
  }

  /* ---- Shared Slirc message/reaction/thread/status renderer for iPhone & Mac ---- */
  function createSlircApi(frame, { phone }) {
    const messages = frame.querySelector(".messages");
    const composer = frame.querySelector(".composer");
    const input = frame.querySelector(".composer-input");
    const send = frame.querySelector(".composer-send");
    const byId = new Map();
    let typingTimer = 0;

    const resetComposer = () => {
      clearTimeout(typingTimer);
      input.classList.remove("typing");
      input.textContent = PLACEHOLDER;
      send.disabled = true;
      composer.querySelector(".typing-row")?.remove();
    };

    return {
      reset() {
        messages.querySelectorAll(".message-entry").forEach((n) => n.remove());
        byId.clear();
        resetComposer();
        const threadRow = frame.querySelector("[data-thread]");
        if (threadRow) threadRow.hidden = true;
        const prsBadge = frame.querySelector('.room[data-badge="prs"] .unread-badge');
        if (prsBadge) { prsBadge.textContent = ""; prsBadge.hidden = true; }
      },
      fade(on) {
        messages.classList.toggle("fading", on);
      },
      add(m) {
        const entry = el("div", "message-entry");
        const msg = el("div", "msg");
        const p = PEOPLE[m.nick] || {};
        msg.innerHTML = `<button type="button" class="message-add" aria-hidden="true"></button><span class="time">${m.time}</span><button type="button" class="nick" style="color: ${nickColor(m.nick)}"><span>${m.nick}</span>${p.kind ? `<small>${p.kind}</small>` : ""}</button>`;
        msg.append(avatar(m.nick, "message-avatar"));
        msg.insertAdjacentHTML("beforeend", `<span class="mobile-time">${m.time}</span>`);
        const body = el("span", "body");
        if (m.replyTo) {
          body.append(el("span", "reply-ref", `${ICON.thread}<span>${escape(m.replyLabel || "Thread reply")}</span>`));
        }
        const copy = el("span", "message-copy", segsHtml(m.segs));
        if (m.photo) copy.append(photoNode());
        body.append(copy);
        msg.append(body);
        entry.append(msg);
        grow(messages, () => messages.append(entry));
        byId.set(m.id, { msg, body, nick: m.nick });
      },
      react(id, emoji, by, count = 1) {
        const m = byId.get(id);
        if (!m) return;
        let chips = m.body.querySelector(".reaction-chips");
        if (!chips) { chips = el("span", "reaction-chips"); m.body.append(chips); }
        const same = [...chips.children].find((c) => c.firstElementChild?.textContent === emoji);
        if (same) { same.querySelector("small").textContent = count; return; }
        const chip = el("button", "reaction-chip stamp" + (by === VIEWER ? " mine" : ""), `<span>${emoji}</span><small>${count}</small>`);
        chip.type = "button";
        chip.title = by;
        chips.append(chip);
      },
      thread(id, count, by) {
        const m = byId.get(id);
        if (!m) return;
        const faces = by.map((nick) => {
          const a = PEOPLE[nick]?.avatar;
          return a ? `<img src="${a}" alt="" title="${nick}">` : `<span style="background:${nickColor(nick)}">${nick[0].toUpperCase()}</span>`;
        }).join("");
        const label = `${count} ${count === 1 ? "reply" : "replies"}` + (phone ? "" : " · Open thread");
        grow(messages, () => {
          let linkEl = m.body.querySelector(".thread-link");
          if (!linkEl) {
            linkEl = el("button", "thread-link");
            linkEl.type = "button";
            m.body.append(linkEl);
          }
          linkEl.innerHTML = `${ICON.thread}<span class="thread-avatars">${faces}</span><span>${label}</span>`;
        });
        const row = frame.querySelector("[data-thread]");
        if (row) {
          row.hidden = false;
          row.querySelector(".thread-name").textContent = "Frontmatter tags (#285)";
        }
      },
      unread(room, count) {
        const badge = frame.querySelector(`.room[data-badge="${room}"] .unread-badge`);
        if (!badge) return;
        badge.textContent = String(count);
        badge.hidden = count === 0;
      },
      status(id, label) {
        const m = byId.get(id);
        if (!m) return;
        composer.querySelector(".typing-row")?.remove();
        if (label === "Working") {
          composer.prepend(el("div", "typing-row", `<span class="typing-avatars"><span class="typing-avatar"><img src="${PEOPLE.claude.avatar}" alt=""></span></span><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>`));
        }
        let node = m.body.querySelector(".agent-request-status");
        if (!label) { node?.remove(); return; }
        if (!node) {
          node = el("span", "agent-request-status");
          node.setAttribute("role", "status");
          m.body.querySelector(".message-copy").append(node);
        }
        node.textContent = label;
      },
      typing(text) {
        if (!phone) return; // Maintainer types from iPhone; Mac receives the sent message live.
        clearTimeout(typingTimer);
        if (!text) {
          input.classList.remove("typing");
          input.textContent = PLACEHOLDER;
          send.disabled = true;
          return;
        }
        input.classList.add("typing");
        send.disabled = false;
        if (REDUCED) { input.textContent = text; return; }
        let i = 0;
        input.textContent = "";
        const step = () => {
          i += 1;
          input.textContent = text.slice(0, i);
          if (i < text.length) typingTimer = setTimeout(step, 42 + Math.random() * 34);
        };
        step();
      },
    };
  }

  /* ---- Slirc iPhone frame ---- */
  function mountPhone(frame) {
    frame.classList.add("frame", "frame--phone", "frame--pair");
    frame.setAttribute("aria-label", `Slirc on iPhone in #${ROOM}`);
    frame.innerHTML = `
      <div class="iphone-status" aria-hidden="true">
        <span class="iphone-time">9:15</span>
        <span class="iphone-island"></span>
        <span class="iphone-icons">
          <img src="/img/ui/iphone-signal.svg" alt="">
          <img src="/img/ui/iphone-wifi.svg" alt="">
          <img src="/img/ui/iphone-battery.svg" alt="">
        </span>
      </div>
      <header>
        <button type="button" class="mobile-back" tabindex="-1" aria-label="Back">${ICON.back}</button>
        <div class="room-heading"><div class="room-heading-main">
          <button type="button" class="room-title" tabindex="-1">
            <span class="room-mark channel" aria-hidden="true">#</span>
            <span class="room-title-text"><span>${ROOM}</span><small class="room-subtitle">${TOPIC}</small></span>
          </button>
        </div></div>
        <button type="button" class="header-icon channel-search-toggle" tabindex="-1" aria-label="Search messages"><span class="menu-icon">${svg('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.34-4.34"/>')}</span></button>
        <button type="button" class="header-icon members-toggle active" tabindex="-1" aria-label="Members"><span class="members-icon"></span></button>
      </header>
      <main class="chat"><div class="messages history-settled"><div class="date-divider">Today</div></div></main>
      <div class="composer" role="group" aria-label="Message composer">
        <div class="composer-editor"><div class="composer-input">${PLACEHOLDER}</div></div>
        <button type="button" class="composer-plus" tabindex="-1" aria-label="Add">${svg('<path d="M5 12h14"/><path d="M12 5v14"/>')}</button>
        <button type="button" class="composer-send" tabindex="-1" aria-label="Send message" disabled>${svg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>')}</button>
      </div>
      <div class="iphone-home" aria-hidden="true"></div>`;

    return createSlircApi(frame, { phone: true });
  }

  /* ---- Slirc for Mac (desktop app) frame ---- */
  function mountDesktop(frame) {
    frame.classList.add("frame", "frame--desktop", "frame--pair");
    frame.setAttribute("aria-label", `Slirc for Mac in #${WIRE}`);
    const channel = (name, extra = "") => `<div class="channel-row"><button type="button" class="room" tabindex="-1" ${extra}><span class="room-mark channel">#</span><span><span class="room-name">${name}</span></span></button></div>`;
    frame.innerHTML = `
      <nav class="instance-rail" aria-hidden="true">
        <div class="instance-rail-list">
          <button type="button" class="instance-rail-item active" tabindex="-1"><span class="instance-rail-pill"></span><span class="workspace-badge logo"><img src="/img/ui/logo.svg" alt=""></span></button>
          <button type="button" class="instance-rail-item" tabindex="-1"><span class="instance-rail-pill"></span><span class="workspace-badge logo"><img src="${GROUP.icon}" alt=""></span></button>
        </div>
        <button type="button" class="instance-rail-item instance-rail-add" tabindex="-1"><span class="workspace-badge"><img src="/img/ui/plus.svg" alt=""></span></button>
      </nav>
      <header>
        <a class="header-logo" href="https://app.slirc.org/" tabindex="-1"><img class="header-mark" src="/img/ui/logo.svg" alt=""><span>slirc.org</span></a>
        <button class="rooms-toggle" type="button" tabindex="-1" aria-label="Collapse sidebar"><svg viewBox="0 0 24 24" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg></button>
        <div class="room-heading"><div class="room-heading-main">
          <button type="button" class="room-title" tabindex="-1">
            <span class="room-mark channel" aria-hidden="true">#</span>
            <span class="room-title-text"><span>${WIRE}</span><small class="room-subtitle">${TOPIC}</small></span>
          </button>
        </div></div>
        <div class="header-dms"></div>
        <button type="button" class="header-icon members-toggle" tabindex="-1" aria-label="Members"><span class="members-icon"></span></button>
      </header>
      <aside class="rooms-sheet" aria-hidden="true">
        <div class="section-row"><button type="button" class="section-title" tabindex="-1">${ICON.right}<span>Channels</span></button><button type="button" class="section-add" tabindex="-1"><img src="/img/ui/plus.svg" alt=""></button></div>
        ${channel("open-chat")}
        <div class="section-row"><button type="button" class="section-title" tabindex="-1">${ICON.right}<span class="group-icon small"><img src="${GROUP.icon}" alt=""></span><span>${GROUP.name}</span></button></div>
        ${channel("general")}
        <div class="channel-row"><button type="button" class="room active" tabindex="-1"><span class="room-mark channel">#</span><span><span class="room-name">${ROOM}</span></span></button></div>
        <div class="channel-row nested-thread" data-thread hidden><button type="button" class="room thread-room" tabindex="-1"><span class="room-mark">${ICON.thread}</span><span><span class="thread-name"></span></span></button></div>
        <div class="channel-row"><button type="button" class="room" data-badge="prs" tabindex="-1"><span class="room-mark channel">#</span><span><span class="room-name">prs</span></span><span class="unread-badge" hidden></span></button></div>
        ${channel("discussions")}
        <div class="section-row"><button type="button" class="section-title" tabindex="-1">${ICON.right}<span>Direct messages</span></button></div>
        <div class="channel-row" data-dm="claude"></div>
        <div class="channel-row" data-dm="lewis"></div>
        <div class="channel-row" data-dm="ricardo"></div>
        <div class="panel-footer"><div class="profile-card"><button type="button" class="profile-main" tabindex="-1"><span class="profile-avatar" data-avatar="bitbonsai"></span><div class="profile-copy"><strong><span>Wolff</span>${ICON.admin}</strong><small>@bitbonsai</small></div></button></div></div>
      </aside>
      <main class="chat"><div class="messages history-settled"><div class="date-divider">Today</div></div></main>
      <div class="composer" role="group" aria-label="Message composer">
        <div class="composer-editor"><div class="composer-input">${PLACEHOLDER}</div></div>
        <button type="button" class="composer-plus" tabindex="-1" aria-label="Add">${svg('<path d="M5 12h14"/><path d="M12 5v14"/>')}</button>
        <button type="button" class="composer-send" tabindex="-1" aria-label="Send message" disabled>${svg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>')}</button>
      </div>`;

    frame.querySelector("[data-avatar]").replaceWith(avatar("bitbonsai", "profile-avatar"));
    for (const nick of ["claude", "lewis", "ricardo"]) {
      const row = frame.querySelector(`[data-dm="${nick}"]`);
      const btn = el("button", "room");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.append(avatar(nick, "room-mark person"), el("span", null, `<span class="room-name">${PEOPLE[nick]?.name || nick}</span>`));
      row.append(btn);
    }

    return createSlircApi(frame, { phone: false });
  }

  /* ---- Halloy IRC frame: the exact same channel on the wire ---- */
  function mountIrc(frame) {
    frame.classList.add("frame", "frame--irc", "frame--pair");
    frame.setAttribute("aria-label", `The same #${WIRE} channel in Halloy IRC`);
    frame.innerHTML = `
      <aside class="irc-side" aria-hidden="true">
        <div class="irc-server">app.slirc.org</div>
        <span class="irc-buffer">#open-chat</span>
        <span class="irc-buffer">#mcpvault-general</span>
        <span class="irc-buffer active">#${WIRE}</span>
        <span class="irc-buffer">#mcpvault-prs</span>
        <span class="irc-buffer">#mcpvault-discussions</span>
        <span class="irc-buffer">#dm-bitbonsai-claude</span>
      </aside>
      <div class="irc-main">
        <div class="irc-title"><span>#${WIRE}</span><small>${TOPIC}</small></div>
        <div class="irc-lines"><div class="irc-rows"></div></div>
        <div class="irc-input" aria-hidden="true"></div>
      </div>`;

    const lines = frame.querySelector(".irc-lines");
    const rows = lines.firstElementChild;
    const line = (time, nick, html, cls = "") => {
      const row = el("div", `irc-line ${cls}`.trim());
      row.innerHTML = `<time>${time}</time><b style="color:${nickColor(nick)}">${nick}</b><span>${html}</span>`;
      grow(rows, () => rows.append(row));
      return row;
    };
    const plain = (segs) => segs.map((s) => escape(
      s.t === "link" && s.label !== s.v ? `${s.label} (${s.v})` : s.v
    )).join("");

    return {
      reset() { rows.innerHTML = ""; },
      fade(on) { lines.classList.toggle("fading", on); },
      add(m) {
        const prefix = m.replyTo ? '<span class="irc-tag" title="IRCv3 +reply tag">+reply</span>' : "";
        line(m.time, m.nick, `${prefix}${plain(m.segs)}`);
        if (m.photo) line(m.time, m.nick, `<a href="${UPLOAD}" target="_blank" rel="noopener noreferrer">${UPLOAD}</a>`);
      },
      react() {},
      thread() {},
      unread() {},
      status() {},
      typing() {},
    };
  }

  /* ---- Synchronized Timeline ---- */
  function apply(renderers, ev) {
    for (const r of renderers) {
      if (ev.type === "msg") r.add(ev);
      else if (ev.type === "react") r.react(ev.id, ev.emoji, ev.by, ev.count);
      else if (ev.type === "thread") r.thread(ev.id, ev.count, ev.by);
      else if (ev.type === "unread") r.unread?.(ev.room, ev.count);
      else if (ev.type === "status") r.status(ev.id, ev.label);
      else if (ev.type === "typing") r.typing(ev.text);
    }
    if (ev.type === "msg") for (const r of renderers) r.typing(null);
  }

  function applyAll(renderers) {
    for (const r of renderers) r.reset();
    for (const ev of SEED) apply(renderers, ev);
    for (const ev of SCRIPT) if (ev.type !== "typing" && ev.type !== "status" && ev.type !== "end") apply(renderers, ev);
  }

  function play(root, renderers) {
    if (REDUCED) {
      applyAll(renderers);
      return { restart() { applyAll(renderers); } };
    }
    let timer = 0;
    let index = 0;
    let started = 0;
    let elapsed = 0;
    let visible = false;

    const start = () => {
      clearTimeout(timer);
      for (const r of renderers) r.reset();
      for (const ev of SEED) apply(renderers, ev);
      index = 0;
      elapsed = 0;
      for (const r of renderers) r.fade(false);
      schedule();
    };
    const schedule = () => {
      clearTimeout(timer);
      if (!visible) return;
      const ev = SCRIPT[index];
      if (!ev) return;
      started = performance.now() - elapsed;
      timer = setTimeout(fire, Math.max(0, ev.at - elapsed));
    };
    const fire = () => {
      const ev = SCRIPT[index];
      elapsed = ev.at;
      index += 1;
      if (ev.type === "end") {
        for (const r of renderers) r.fade(true);
        timer = setTimeout(start, 900);
        return;
      }
      apply(renderers, ev);
      schedule();
    };
    new IntersectionObserver(([entry]) => {
      const now = entry.isIntersecting;
      if (now && !visible) { visible = true; schedule(); }
      else if (!now && visible) { visible = false; elapsed += performance.now() - started; clearTimeout(timer); }
    }, { threshold: 0.15 }).observe(root);

    for (const r of renderers) r.reset();
    for (const ev of SEED) apply(renderers, ev);
    return {
      restart() {
        visible = true;
        start();
      },
    };
  }

  /* ---- Agent pairing demo: command runs locally, then @claude joins the members list ---- */
  function mountAgent(root) {
    const list = root.querySelector(".member-list");
    const count = root.querySelector("[data-count]");
    const online = root.querySelector("[data-online]");
    const term = (name) => root.querySelector(`[data-term="${name}"]`);
    const memberRow = (nick) => {
      const p = PEOPLE[nick];
      const row = el("button", "member-row online");
      row.type = "button";
      row.tabIndex = -1;
      row.append(avatar(nick, "room-mark person"));
      const copy = el("span", "member-copy");
      copy.innerHTML = `<span class="member-nick"><span>${p.name || nick}</span>${p.admin ? ICON.admin : ""}${p.kind === "agent" ? '<span class="agent-mark" aria-hidden="true">agent</span>' : ""}</span>${p.sub ? `<small>${p.sub}</small>` : ""}`;
      row.append(copy);
      return row;
    };
    for (const nick of ["bitbonsai", "lewis", "ricardo"]) list.append(memberRow(nick));

    const CMD = "npx slirc-agent@latest app.slirc.org Xk3fP9qLm2aB";
    const log = term("log");
    const steps = ["sent", "tool", "out", "say", "done"];
    const show = (name) => { term(name).hidden = false; };
    const arrive = () => {
      if (list.querySelector('[data-nick="claude"]')) return;
      const row = memberRow("claude");
      row.dataset.nick = "claude";
      row.classList.add("arrive");
      list.append(row);
      count.textContent = "4 members";
      online.textContent = "4";
    };
    const leave = () => {
      list.querySelector('[data-nick="claude"]')?.remove();
      count.textContent = "3 members";
      online.textContent = "3";
    };
    if (REDUCED) { steps.forEach(show); arrive(); return; }

    let timers = [];
    const after = (ms, fn) => timers.push(setTimeout(fn, ms));
    const type = (node, text, done) => {
      let i = 0;
      const step = () => {
        i += 1;
        node.textContent = text.slice(0, i);
        if (i < text.length) after(36 + Math.random() * 32, step);
        else after(400, done);
      };
      step();
    };
    const run = () => {
      steps.forEach((n) => { term(n).hidden = true; });
      log.classList.remove("fading");
      term("cmd").textContent = "";
      after(600, () => type(term("cmd"), CMD, () => {
        term("cmd").textContent = "";
        show("sent");
        after(700, () => show("tool"));
        after(1000, arrive);
        after(2500, () => show("out"));
        after(4100, () => show("say"));
        after(5000, () => show("done"));
        after(9500, () => { log.classList.add("fading"); leave(); });
        after(10200, run);
      }));
    };
    let visible = false;
    new IntersectionObserver(([entry]) => {
      const now = entry.isIntersecting;
      if (now && !visible) { visible = true; run(); }
      else if (!now && visible) { visible = false; timers.forEach(clearTimeout); timers = []; }
    }, { threshold: 0.35 }).observe(root);
  }

  const agent = document.querySelector('[data-demo="agent"]');
  if (agent) mountAgent(agent);

  const pair = document.querySelector('[data-demo="hero-pair"]');
  if (pair) {
    const phoneEl = pair.querySelector('[data-pair="phone"]');
    const macEl = pair.querySelector('[data-pair="mac"]');
    const ircEl = pair.querySelector('[data-pair="irc"]');
    if (phoneEl && macEl && ircEl) {
      const ctrl = play(pair, [mountPhone(phoneEl), mountDesktop(macEl), mountIrc(ircEl)]);
      const replay = pair.querySelector("[data-replay]");
      if (replay) replay.addEventListener("click", () => ctrl.restart());

      const tabs = [...pair.querySelectorAll("[data-pair-tab]")];
      const panels = { mac: macEl, irc: ircEl };
      const meta = pair.querySelector("[data-pair-meta]");
      const metaText = { mac: `#${WIRE}`, irc: `#${WIRE} · IRCv3 +reply` };
      const selectView = (name, focus = false) => {
        for (const tab of tabs) {
          const on = tab.dataset.pairTab === name;
          tab.setAttribute("aria-selected", String(on));
          tab.tabIndex = on ? 0 : -1;
          if (on && focus) tab.focus();
        }
        for (const [k, panel] of Object.entries(panels)) {
          panel.hidden = k !== name;
        }
        if (meta) meta.textContent = metaText[name] || "";
      };
      tabs.forEach((tab, i) => {
        tab.addEventListener("click", () => selectView(tab.dataset.pairTab));
        tab.addEventListener("keydown", (e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
            selectView(next.dataset.pairTab, true);
          }
        });
      });
      selectView("mac");
    }
  }
})();

/* Guide dialogs: the link opens a short answer in place; without JS it goes to the docs. */
(() => {
  for (const link of document.querySelectorAll("[data-dialog]")) {
    const dlg = document.getElementById(link.dataset.dialog);
    if (!dlg || typeof dlg.showModal !== "function") continue;
    link.addEventListener("click", (e) => { e.preventDefault(); dlg.showModal(); });
    for (const close of dlg.querySelectorAll("[data-close]")) close.addEventListener("click", () => dlg.close());
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  }
})();

/* Copy buttons for terminal commands. */
(() => {
  for (const btn of document.querySelectorAll("[data-copy]")) {
    const idle = btn.textContent;
    let timer = 0;
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.textContent = "Copied";
        btn.classList.add("copied");
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.textContent = idle;
          btn.classList.remove("copied");
        }, 1800);
      } catch {
        // Clipboard unavailable; leave command selectable as-is.
      }
    });
  }
})();

/* Phone menu: a blurred full-page overlay; the hamburger becomes an X. */
(() => {
  const btn = document.querySelector(".menu-btn");
  const menu = document.getElementById("menu");
  if (!btn || !menu) return;
  const set = (open) => {
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    document.body.style.overflow = open ? "hidden" : "";
  };
  btn.addEventListener("click", () => set(menu.hidden));
  menu.addEventListener("click", (e) => { if (e.target === menu || e.target.closest("a")) set(false); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) set(false); });
})();
