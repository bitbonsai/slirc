import "./fixture.ts";

process.env.APP_HOST = "app.slirc.org";

import { describe, expect, test } from "bun:test";

const rooms = await import("../src/rooms.ts");

describe("membership", () => {
  test("open channels are open to every account", () => {
    expect(rooms.isMember("anyone", "#help")).toBe(true);
    expect(rooms.isMember("anyone", "#untitled")).toBe(false);
  });

  test("memberChannels includes open channels", () => {
    expect(rooms.memberChannels("brand-new")).toContain("#help");
  });

  test("workspace channels are discoverable and joinable without exposing secret channels", async () => {
    const { db } = await import("../src/db.ts");
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#garden', 'alice', 'workspace', 1), ('#vault', 'alice', 'secret', 1)").run();
    expect(rooms.visibleChannels("bob").map((item) => item.channel)).toEqual(["#garden"]);
    expect(rooms.joinWorkspaceChannel("bob", "#garden")).toBe(true);
    expect(rooms.memberChannels("bob")).toContain("#garden");
    expect(rooms.joinWorkspaceChannel("bob", "#vault")).toBe(false);
    expect(rooms.leaveChannel("alice", "#garden")).toBe(false);
    expect(rooms.leaveChannel("bob", "#garden")).toBe(true);
    expect(rooms.memberChannels("bob")).not.toContain("#garden");
  });
});

describe("direct conversations", () => {
  test("maps a pair to one private channel and keeps it out of contacts", async () => {
    const { db } = await import("../src/db.ts");
    db.query(`INSERT INTO accounts (nick, email, verified_at, created_at) VALUES
              ('testuser-alpha', 'alpha@example.com', 1, 1), ('testuser-beta', 'beta@example.com', 1, 1)`).run();
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#test-shared', 'testuser-alpha', 'secret', 1)").run();
    db.query("INSERT INTO channel_members (channel, nick) VALUES ('#test-shared', 'testuser-alpha'), ('#test-shared', 'testuser-beta')").run();
    expect(rooms.sharedContacts("testuser-alpha")).toEqual(["testuser-beta"]);
    const direct = rooms.createDirectConversation("testuser-alpha", "testuser-beta", "testuser-alpha");
    // Both nicks carry the delimiter, so the pair goes to the hashed namespace.
    expect(direct.channel).toMatch(/^#dm-[0-9a-f]{56}$/);
    expect(rooms.directConversation("testuser-beta", "testuser-alpha")).toEqual({ channel: direct.channel, nick: "testuser-alpha" });
    expect(rooms.directConversations("testuser-alpha")).toEqual([{ channel: direct.channel, nick: "testuser-beta" }]);
    expect(rooms.visibleChannels("testuser-alpha").map((item) => item.channel)).not.toContain(direct.channel);
    db.query("DELETE FROM accounts WHERE nick = 'testuser-beta'").run();
    expect(rooms.directConversations("testuser-alpha")).toEqual([]);
  });

  test("short pairs stay readable; long pairs hash instead of truncating, so they never collide", () => {
    expect(rooms.directChannelName("Bob", "alice")).toBe("#dm-alice-bob");
    // Truncating `#dm-<first>-<second>` to 63 characters would give these two pairs one channel.
    const base = "a".repeat(30);
    const one = rooms.directChannelName(`${base}x1`, `${base}y1`);
    const two = rooms.directChannelName(`${base}x1`, `${base}y2`);
    expect(`#dm-${base}x1-${base}y1`.slice(0, 63)).toBe(`#dm-${base}x1-${base}y2`.slice(0, 63));
    expect(one).not.toBe(two);
    expect(one).toMatch(/^#dm-[0-9a-f]{56}$/);
    expect(one.length).toBeLessThanOrEqual(63);
    expect(rooms.directChannelName(`${base}y1`, `${base}x1`)).toBe(one);
  });

  test("close state is account-scoped, survives reload, and reopening preserves pair and channel", async () => {
    const { db } = await import("../src/db.ts");
    db.query(`INSERT INTO accounts (nick, email, verified_at, created_at) VALUES
              ('close-alpha', 'close-alpha@example.com', 1, 1), ('close-beta', 'close-beta@example.com', 1, 1)`).run();
    const alpha = db.query("SELECT account_id FROM accounts WHERE nick = 'close-alpha'").get() as { account_id: string };
    const beta = db.query("SELECT account_id FROM accounts WHERE nick = 'close-beta'").get() as { account_id: string };
    const direct = rooms.createDirectConversation("close-alpha", "close-beta", "close-alpha");

    expect(rooms.closeDirectConversation(alpha.account_id, "close-alpha", "close-beta")).toBe(true);
    expect(rooms.directConversations("close-alpha")).toEqual([]);
    // A fresh auth/list read on another device uses same server-persisted account state.
    expect(rooms.directConversations("close-beta")).toEqual([{ channel: direct.channel, nick: "close-alpha" }]);
    expect(db.query("SELECT channel FROM direct_conversations WHERE channel = ?").get(direct.channel)).toBeTruthy();
    expect(db.query("SELECT channel FROM channels WHERE channel = ?").get(direct.channel)).toBeTruthy();

    rooms.reopenDirectConversation(alpha.account_id, direct.channel);
    expect(rooms.directConversations("close-alpha")).toEqual([{ channel: direct.channel, nick: "close-beta" }]);
    expect(rooms.directConversations("close-beta")).toEqual([{ channel: direct.channel, nick: "close-alpha" }]);
    expect(db.query("SELECT account_id FROM accounts WHERE nick = 'close-beta'").get()).toEqual(beta);
  });

  test("a DM peer stays a contact after closing, and a new message reopens the DM for both", async () => {
    const { db } = await import("../src/db.ts");
    db.query(`INSERT INTO accounts (nick, email, verified_at, created_at) VALUES
              ('reopen-alpha', 'reopen-alpha@example.com', 1, 1), ('reopen-beta', 'reopen-beta@example.com', 1, 1)`).run();
    const alpha = db.query("SELECT account_id FROM accounts WHERE nick = 'reopen-alpha'").get() as { account_id: string };
    const beta = db.query("SELECT account_id FROM accounts WHERE nick = 'reopen-beta'").get() as { account_id: string };
    const direct = rooms.createDirectConversation("reopen-beta", "reopen-alpha", "reopen-beta");
    expect(rooms.sharedContacts("reopen-alpha")).toContain("reopen-beta");
    expect(rooms.sharedContacts("reopen-beta")).toContain("reopen-alpha");

    rooms.closeDirectConversation(alpha.account_id, "reopen-alpha", "reopen-beta");
    rooms.closeDirectConversation(beta.account_id, "reopen-beta", "reopen-alpha");
    expect(rooms.directConversations("reopen-alpha")).toEqual([]);
    expect(rooms.sharedContacts("reopen-alpha")).toContain("reopen-beta");

    expect(rooms.reopenDirectOnMessage(direct.channel.toUpperCase()).sort()).toEqual(["reopen-alpha", "reopen-beta"]);
    expect(rooms.directConversations("reopen-alpha")).toEqual([{ channel: direct.channel, nick: "reopen-beta" }]);
    expect(rooms.directConversations("reopen-beta")).toEqual([{ channel: direct.channel, nick: "reopen-alpha" }]);
    // Rooms and unknown DM names are not pairs and change nothing.
    expect(rooms.reopenDirectOnMessage("#help")).toEqual([]);
    expect(rooms.reopenDirectOnMessage("#dm-nobody")).toEqual([]);
  });

  test("unregisters a direct channel before deleting local records", async () => {
    const { db } = await import("../src/db.ts");
    const direct = rooms.createDirectConversation("delete-alpha", "delete-beta", "delete-alpha");
    const unregistered: string[] = [];

    expect(await rooms.deleteDirectConversation("delete-alpha", "delete-beta", async (channel) => { unregistered.push(channel); })).toBe(true);
    expect(unregistered).toEqual([direct.channel]);
    expect(rooms.directConversation("delete-alpha", "delete-beta")).toBeNull();
    expect(db.query("SELECT 1 FROM channels WHERE channel = ?").get(direct.channel)).toBeNull();
    expect(db.query("SELECT 1 FROM channel_members WHERE channel = ?").get(direct.channel)).toBeNull();
  });

  test("clears each DM channel before unregistering it and never touches another pair", async () => {
    const { db } = await import("../src/db.ts");
    const direct = rooms.createDirectConversation("purge-alpha", "purge-beta", "purge-alpha");
    const other = rooms.createDirectConversation("purge-gamma", "purge-delta", "purge-gamma");
    const order: string[] = [];

    await rooms.deleteDirectConversation("purge-alpha", "purge-beta",
      async (channel) => { order.push(`unregister ${channel}`); },
      async (channel) => { order.push(`clear ${channel}`); });

    expect(order).toEqual([`clear ${direct.channel}`, `unregister ${direct.channel}`]);
    expect(order.some((line) => line.includes(other.channel))).toBe(false);
  });

  test("a throwing history clear cannot block unregistering the DM", async () => {
    const { db } = await import("../src/db.ts");
    const direct = rooms.createDirectConversation("throw-alpha", "throw-beta", "throw-alpha");
    const unregistered: string[] = [];

    await rooms.deleteDirectConversation("throw-alpha", "throw-beta",
      async (channel) => { unregistered.push(channel); },
      async () => { throw new Error("purge exploded"); });

    expect(unregistered).toEqual([direct.channel]);
    expect(rooms.directConversation("throw-alpha", "throw-beta")).toBeNull();
    expect(db.query("SELECT 1 FROM channels WHERE channel = ?").get(direct.channel)).toBeNull();
  });
});

describe("channel deletion", () => {
  test("clears the channel before it unregisters", async () => {
    const { db } = await import("../src/db.ts");
    db.query("INSERT INTO channels (channel, owner, visibility, created_at) VALUES ('#purge-parent', 'purge-owner', 'secret', 1)").run();
    const order: string[] = [];

    await rooms.deleteChannelTree("#purge-parent",
      async (channel) => { order.push(`unregister ${channel}`); },
      async (channel) => { order.push(`clear ${channel}`); });

    expect(order).toEqual(["clear #purge-parent", "unregister #purge-parent"]);
    expect(db.query("SELECT 1 FROM channels WHERE channel = '#purge-parent'").get()).toBeNull();
  });
});

describe("magic-link next validation", () => {
  test("accepts same-origin paths only", () => {
    expect(rooms.isValidNext("/join/abc-123")).toBe(true);
    expect(rooms.isValidNext("/")).toBe(true);
    expect(rooms.isValidNext("//evil.example")).toBe(false);
    expect(rooms.isValidNext("https://evil.example")).toBe(false);
    expect(rooms.isValidNext("")).toBe(false);
    expect(rooms.isValidNext(undefined)).toBe(false);
  });
});
