import { buildClient } from "../http/assets.ts";
import { currentUser, verifiedHuman } from "../http/session.ts";
import { testflightUrl } from "../testflight.ts";
import { streamSSE } from "hono/streaming";
import { subscribe } from "../live.ts";
import { ownerAgentRequestStates } from "../agent-session-transport.ts";
import { openRequestsFor, requestCard } from "../agent-connect.ts";

export const eventsTiming = { keepaliveMs: 25_000 };
import { Hono } from "hono";

export const system = new Hono();

system.get("/healthz", (c) => c.json({ status: "ok" }));

system.get("/api/version", async (c) => {
  c.header("Cache-Control", "no-store");
  const build = await buildClient();
  return c.json({ version: build?.version || "" });
});

system.get("/api/apps", (c) => {
  c.header("Cache-Control", "no-store");
  if (!currentUser(c)) return c.json({ error: "not signed in" }, 401);
  if (!verifiedHuman(c)) return c.json({ error: "verified account required" }, 403);
  return c.json({ testflight: testflightUrl(process.env.TESTFLIGHT_URL) });
});

system.get("/api/events", (c) => {
  const nick = currentUser(c);
  if (!nick) return c.json({ error: "not signed in" }, 401);
  c.header("Cache-Control", "no-store");
  return streamSSE(c, async (stream) => {
    const queue: { event: string; data: unknown }[] = [];
    let wake: (() => void) | null = null;
    let open = true;
    const unsubscribe = subscribe(nick, (event, data) => {
      queue.push({ event, data });
      wake?.();
      wake = null;
    });
    stream.onAbort(() => {
      open = false;
      unsubscribe();
      wake?.();
      wake = null;
    });
    await stream.writeSSE({ event: "ready", data: "1" });
    await stream.writeSSE({ event: "agent-requests", data: JSON.stringify(ownerAgentRequestStates(nick)) });

    for (const request of openRequestsFor(nick)) await stream.writeSSE({ event: "agent-connect-request", data: JSON.stringify(requestCard(request)) });
    while (open) {
      if (!queue.length) {
        const idle = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => { wake = null; resolve(true); }, eventsTiming.keepaliveMs);
          wake = () => { clearTimeout(timer); resolve(false); };
        });
        if (idle && open) { try { await stream.write(": keepalive\n\n"); } catch { break; } continue; }
      }
      while (open && queue.length) {
        const item = queue.shift() as { event: string; data: unknown };
        await stream.writeSSE({ event: item.event, data: JSON.stringify(item.data) });
      }
    }
  });
});
