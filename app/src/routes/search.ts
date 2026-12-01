import { Hono } from "hono";
import { createLimiter } from "../request-security.ts";
import { currentUser, verifiedHuman } from "../http/session.ts";
import { searchIndexedMessages, type GlobalSearchKind } from "../message-search.ts";

export const search = new Hono();

const searchLimit = createLimiter({ limit: 240, windowMs: 60_000 });

search.get("/api/search", (c) => {
  c.header("Cache-Control", "private, no-store");
  if (!currentUser(c)) return c.json({ error: "not signed in" }, 401);
  const account = verifiedHuman(c);
  if (!account) return c.json({ error: "members only" }, 403);
  if (!searchLimit.check(account.id)) return c.json({ error: "Too many searches. Try again in a minute." }, 429);

  const q = (c.req.query("q") || "").trim().slice(0, 200);
  const inFilter = (c.req.query("in") || "").trim().slice(0, 64);
  const from = (c.req.query("from") || "").trim().slice(0, 64);
  const rawKind = (c.req.query("kind") || "").trim().toLowerCase();
  const kind: GlobalSearchKind | null = rawKind === "images" || rawKind === "links" ? rawKind : null;
  const limitParam = Number(c.req.query("limit"));
  const offsetParam = Number(c.req.query("offset"));

  const result = searchIndexedMessages(account.nick, {
    q,
    in: inFilter || undefined,
    from: from || undefined,
    kind,
    limit: Number.isInteger(limitParam) && limitParam > 0 ? limitParam : undefined,
    offset: Number.isInteger(offsetParam) && offsetParam > 0 && offsetParam <= 10_000 ? offsetParam : 0,
  });

  return c.json(result);
});
