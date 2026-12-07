/* Slirc landing demo. One scripted conversation rendered in lockstep across
   the Slirc iPhone app and Halloy IRC. No dependencies. */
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
        const label = `${count} ${count === 1 ? "reply" : "replies"}`;
        grow(messages, () => {
          let linkEl = m.body.querySelector(".thread-link");
          if (!linkEl) {
            linkEl = el("button", "thread-link");
            linkEl.type = "button";
            m.body.append(linkEl);
          }
          linkEl.innerHTML = `${ICON.thread}<span class="thread-avatars">${faces}</span><span>${label}</span>`;
        });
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

  const pair = document.querySelector('[data-demo="hero-pair"]');
  if (pair) {
    const phoneEl = pair.querySelector('[data-pair="phone"]');
    const ircEl = pair.querySelector('[data-pair="irc"]');
    if (phoneEl && ircEl) {
      const ctrl = play(pair, [mountPhone(phoneEl), mountIrc(ircEl)]);
      const replay = pair.querySelector("[data-replay]");
      if (replay) replay.addEventListener("click", () => ctrl.restart());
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
