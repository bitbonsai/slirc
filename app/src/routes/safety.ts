import { Hono } from "hono";
import { currentUser, verifiedHuman, appOrigin } from "../http/session.ts";
import { accountByNick } from "../accounts.ts";
import { adminNicks } from "../admin-ops.ts";
import { canReadChannelForModeration } from "../http/authz.ts";
import { resend } from "../http/mail.ts";
import { mailLimitAt, mailsSentToday } from "../mail-count.ts";
import { contactEmail } from "../config.ts";
import { reportEmail } from "../email.ts";
import { blockedNicks, recordReport, setBlocked } from "../safety.ts";
import { normalized } from "../rooms.ts";
import { createLimiter } from "../request-security.ts";

export const safety = new Hono();

// Ten reports an hour per account: enough for a bad evening, not enough to flood the admins' inbox.
export const reportLimit = createLimiter({ limit: 10 });

const clip = (value: unknown, max: number) => typeof value === "string" && value.trim() ? value.replace(/[\p{Cc}]+/gu, " ").trim().slice(0, max) : null;

function personFor(c: any) {
  const me = verifiedHuman(c);
  const other = accountByNick(String(c.req.param("nick") || "").replace(/^@/, ""));
  return { me, other: other && me && other.id !== me.id ? other : null };
}

safety.get("/api/blocks", (c) => {
  const me = verifiedHuman(c);
  if (!me) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  c.header("Cache-Control", "no-store");
  return c.json({ blocked: blockedNicks(me.nick) });
});

safety.put("/api/blocks/:nick", (c) => {
  const { me, other } = personFor(c);
  if (!me) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!other || other.kind !== "human") return c.json({ error: "person not found" }, 404);
  setBlocked(me.id, other.id, true);
  return c.json({ blocked: blockedNicks(me.nick) });
});

safety.delete("/api/blocks/:nick", (c) => {
  const { me, other } = personFor(c);
  if (!me) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  if (!other) return c.json({ error: "person not found" }, 404);
  setBlocked(me.id, other.id, false);
  return c.json({ blocked: blockedNicks(me.nick) });
});

// A report is stored first, then mailed to the workspace admins and the contact address, under the
// daily mail limit. A mail that can't go out still leaves the row for an admin to find.
safety.post("/api/reports", async (c) => {
  const me = verifiedHuman(c);
  if (!me) return c.json({ error: "verified account required" }, currentUser(c) ? 403 : 401);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const other = typeof body?.nick === "string" ? accountByNick(body.nick.replace(/^@/, "")) : null;
  if (!other || other.id === me.id) return c.json({ error: "person not found" }, 404);
  if (!reportLimit.check(me.id)) return c.json({ error: "You've sent a lot of reports. Try again later." }, 429);
  // Only a conversation the reporter can read is named; anything else is dropped, not trusted.
  const rawChannel = typeof body?.channel === "string" && body.channel.startsWith("#") ? normalized(body.channel) : null;
  const channel = rawChannel && canReadChannelForModeration(me.nick, rawChannel) ? rawChannel : null;
  const msgid = channel ? clip(body?.msgid, 128) : null;
  const excerpt = channel ? clip(body?.text, 500) : null;
  const reason = clip(body?.reason, 500);
  const id = recordReport({ reporterId: me.id, reportedId: other.id, msgid, channel, excerpt, reason });
  const to = [...new Set([...adminNicks().map((nick) => accountByNick(nick)?.email), contactEmail()].filter((email): email is string => !!email))];
  const sent = mailsSentToday();
  if (resend && process.env.RESEND_FROM && to.length && sent !== null && sent < mailLimitAt()) {
    // DMs and groups have internal names; the email says what kind of place it was instead.
    const where = channel && /^#(dm|g)-/i.test(channel) ? "a DM" : channel;
    const email = reportEmail({ reporter: me.nick, reported: other.nick, channel: where, excerpt, reason, origin: appOrigin(c.req.header("Host")) });
    try {
      const { error } = await resend.emails.send({ from: process.env.RESEND_FROM, to, subject: email.subject, html: email.html, text: email.text }, { idempotencyKey: `report/${id}` });
      if (error) console.error("report email failed:", error.message);
    } catch (error) {
      console.error("report email outcome uncertain:", error instanceof Error ? error.message : error);
    }
  }
  return c.json({ ok: true }, 201);
});
