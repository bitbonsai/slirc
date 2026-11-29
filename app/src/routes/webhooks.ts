import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sameOriginJson, verifiedHuman, appOrigin } from "../http/session.ts";
import { appError, pairingIp } from "../http/common.ts";
import { createLimiter } from "../request-security.ts";
import { db } from "../db.ts";
import { channelInfo, isMember, joinWorkspaceChannel } from "../rooms.ts";
import { allowChannelAccess, grantChannelAccess } from "../grants.ts";
import { channelsChanged } from "../live.ts";
import { postNote } from "../update-notes.ts";
import { HOOK_NICK } from "../../shared/service-bots.ts";
import {
  MAX_BODY_BYTES, cleanLabel, createWebhook, deleteWebhook, listWebhooks, markUsed, payloadText,
  rotateWebhook, verifyWebhook, webhookChannels, webhookMessage, webhookTarget,
} from "../webhooks.ts";

export const webhooks = new Hono();

// Management is admin-only, like Bots: a webhook URL can post into any channel it is bound to.
// Writes need same Origin, JSON and the X-Slirc-Webhooks header, so a forged form cannot mint one.
function admin(c: any, write: boolean): Response | null {
  c.header("Cache-Control", "no-store");
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "not signed in" }, 401);
  if (account.role !== "admin") return c.json({ error: "admin required" }, 403);
  if (write && !sameOriginJson(c, "X-Slirc-Webhooks")) return c.json({ error: "same-origin request required" }, 403);
  return null;
}

const hookUrl = (c: any, id: string, secret: string) => `${appOrigin(c.req.header("Host"))}/api/hooks/${id}/${secret}`;

webhooks.get("/api/webhooks", (c) => {
  const refused = admin(c, false);
  if (refused) return refused;
  const nick = verifiedHuman(c)!.nick;
  const channels = webhookChannels();
  return c.json({ webhooks: listWebhooks(), channels, joined: channels.filter((channel) => isMember(nick, channel)) });
});

// Open a webhook's channel: an admin not in it joins first, the same way anyone joins a workspace
// channel. A secret channel gets the +I grant and invite that adding a member uses.
webhooks.post("/api/webhooks/open", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const body = await c.req.json().catch(() => null) as { channel?: unknown } | null;
  const channel = webhookTarget(body?.channel);
  if (!channel) return c.json({ error: "channel not found" }, 404);
  const nick = verifiedHuman(c)!.nick;
  if (isMember(nick, channel)) return c.json({ channel, joined: false });
  try {
    if (channelInfo(channel)?.visibility === "secret") {
      await grantChannelAccess(channel, nick);
      db.query("INSERT INTO channel_members (channel, nick) VALUES (?, ?) ON CONFLICT DO NOTHING").run(channel, nick);
    } else if (!joinWorkspaceChannel(nick, channel)) return c.json({ error: "channel is unavailable" }, 404);
  } catch (error) {
    return appError(c, error, "Could not join the channel.");
  }
  channelsChanged(channel, [nick], true);
  return c.json({ channel, joined: true });
});

webhooks.post("/api/webhooks", bodyLimit({ maxSize: 4_096 }), async (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const body = await c.req.json().catch(() => null) as { channel?: unknown; label?: unknown } | null;
  const label = cleanLabel(body?.label);
  if (!label) return c.json({ error: "Give the webhook a name." }, 400);
  const channel = webhookTarget(body?.channel);
  if (!channel) return c.json({ error: "Pick a channel. Webhooks can't post into DMs or threads." }, 400);
  const hook = createWebhook(channel, label, verifiedHuman(c)!.id);
  return c.json({ id: hook.id, channel, label, url: hookUrl(c, hook.id, hook.secret) }, 201);
});

webhooks.post("/api/webhooks/:id/rotate", (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  const id = c.req.param("id");
  const secret = rotateWebhook(id);
  if (!secret) return c.json({ error: "webhook not found" }, 404);
  return c.json({ id, url: hookUrl(c, id, secret) });
});

webhooks.delete("/api/webhooks/:id", (c) => {
  const refused = admin(c, true);
  if (refused) return refused;
  if (!deleteWebhook(c.req.param("id"))) return c.json({ error: "webhook not found" }, 404);
  return c.body(null, 204);
});

// Ingest: no session and no CSRF, the secret in the path is the credential. Every failure to match
// is the same 404, and the per-address limit runs before the secret check so guessing is slow.
const ipLimit = createLimiter({ limit: 60, windowMs: 60_000 });
const hookLimit = createLimiter({ limit: 10, windowMs: 60_000 });
const tooMany = (c: any) => { c.header("Retry-After", "60"); return c.json({ error: "Too many webhook posts. Try again in a minute." }, 429); };

webhooks.post("/api/hooks/:id/:secret", bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: "Payload too large. The limit is 16 KB." }, 413) }), async (c) => {
  c.header("Cache-Control", "no-store");
  if (!ipLimit.check(pairingIp(c))) return tooMany(c);
  const hook = verifyWebhook(c.req.param("id"), c.req.param("secret"));
  const info = hook ? channelInfo(hook.channel) : null;
  if (!hook || webhookTarget(hook.channel) !== hook.channel) return c.json({ error: "not found" }, 404);
  if (!hookLimit.check(hook.id)) return tooMany(c);
  const text = payloadText(await c.req.text(), c.req.header("Content-Type") || "");
  if (!text) return c.json({ error: "Nothing to post. Send text/plain, or JSON with text, content, attachments, blocks or embeds." }, 400);
  try {
    // A secret (+si) channel only lets in accounts on its +I list.
    if (info?.visibility === "secret") await allowChannelAccess(hook.channel, HOOK_NICK);
    await postNote(hook.channel, webhookMessage(hook.label, text), 30_000, HOOK_NICK);
    markUsed(hook.id);
    return c.json({ ok: true });
  } catch (error) {
    return appError(c, error, "Could not post the webhook message.");
  }
});
