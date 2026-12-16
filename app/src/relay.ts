import { isIP } from "node:net";
import type { SlircMode } from "./config.ts";
import { sanitizeLine } from "./irc.ts";
import { trustedProxies } from "./request-security.ts";
import { hasBlockedWord } from "./word-filter.ts";

export type RelaySocketData = {
  guest?: boolean;
  tokenHash: string;
  nick: string;
  ip: string;
  tcp?: Promise<{ write: (data: string) => void; end: () => void }>;

  awaitingAuthenticate: boolean;

  batches?: Map<string, { lines: string[]; texts: string[]; target: string; cid: string }>;
};

type MinimalSocket = { close: (code?: number, reason?: string) => void; data: RelaySocketData };

const socketsByToken = new Map<string, Set<MinimalSocket>>();

export function trackSocket(tokenHash: string, ws: MinimalSocket): void {
  let set = socketsByToken.get(tokenHash);
  if (!set) { set = new Set(); socketsByToken.set(tokenHash, set); }
  set.add(ws);
}

export function untrackSocket(tokenHash: string, ws: MinimalSocket): void {
  const set = socketsByToken.get(tokenHash);
  if (!set) return;
  set.delete(ws);
  if (!set.size) socketsByToken.delete(tokenHash);
}

export function closeSessionSockets(tokenHash: string): void {
  const set = socketsByToken.get(tokenHash);
  if (!set) return;
  for (const ws of set) { try { ws.close(1000, "session revoked"); } catch {} }
  socketsByToken.delete(tokenHash);
}

export function openSocketCount(): number {
  let count = 0;
  for (const set of socketsByToken.values()) count += set.size;
  return count;
}

export function originAllowed(origin: string | null | undefined, expected: string): boolean {
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(expected).origin; } catch { return false; }
}

export function clientIp(headers: Headers, fallback: string, trusted = trustedProxies()): string {
  const peer = fallback.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
  if (peer && trusted.has(peer)) {
    const forwarded = headers.get("X-Forwarded-For")?.split(",").at(-1)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return peer || "127.0.0.1";
}

export function webircLine(pass: string, clientHost: string, clientIp: string): string {
  return `WEBIRC ${pass} slirc ${clientHost} ${clientIp}`;
}

export function marksAuthenticateRequest(line: string): boolean {
  return /^AUTHENTICATE\s+PLAIN\s*$/i.test(line);
}

export function isAuthenticateResponse(line: string): boolean {
  return /^AUTHENTICATE\s+\S+/i.test(line) && !marksAuthenticateRequest(line);
}

export function encodeSaslPlain(account: string, password: string): string {
  return Buffer.from(`\0${account}\0${password}`, "utf8").toString("base64");
}

export function rewriteAuthenticateLine(line: string, data: RelaySocketData, passwordFor: (nick: string) => string | null | undefined): string {
  if (marksAuthenticateRequest(line)) { data.awaitingAuthenticate = true; return line; }
  if (!data.awaitingAuthenticate || !isAuthenticateResponse(line)) return line;
  data.awaitingAuthenticate = false;
  const password = passwordFor(data.nick);
  if (!password) return line;
  return `AUTHENTICATE ${encodeSaslPlain(data.nick, password)}`;
}

export type RelayDeps = {

  sessionByToken: (token: string) => { nick: string; tokenHash: string } | null;
  ircPasswordFor: (nick: string) => string | null | undefined;
  appOrigin: string;

  isAllowedClientOrigin?: (origin: string | null | undefined) => boolean;
  ergoHost: string;
  ergoPort: number;
  webircPass?: string;

  mode: SlircMode;

  onLine?: (line: string) => void;
  connectSocket?: (host: string, port: number, onData: (chunk: Buffer) => void, onEnd: () => void) => Promise<{ write: (data: string) => void; end: () => void }>;
};

const WS_TOKEN_PROTOCOL_PREFIX = "slirc-token.";

function nonCookieTokenFromRequest(req: Request): { token: string; protocol?: string } | null {
  const bearer = req.headers.get("Authorization")?.match(/^Bearer\s+([A-Za-z0-9_-]+)$/i)?.[1];
  if (bearer) return { token: bearer };
  const protocols = req.headers.get("Sec-WebSocket-Protocol");
  if (protocols) {
    for (const part of protocols.split(",")) {
      const trimmed = part.trim();
      if (trimmed.startsWith(WS_TOKEN_PROTOCOL_PREFIX)) {
        const candidate = trimmed.slice(WS_TOKEN_PROTOCOL_PREFIX.length);
        if (candidate && /^[A-Za-z0-9_-]+$/.test(candidate)) return { token: candidate, protocol: trimmed };
      }
    }
  }
  return null;
}

function tokenFromRequest(req: Request, allowCookie: boolean): { token: string; protocol?: string } | null {
  if (allowCookie) {
    const cookie = req.headers.get("Cookie")?.match(/(?:^|; )slirc_session=([^;]+)/)?.[1];
    if (cookie) return { token: cookie };
  }
  return nonCookieTokenFromRequest(req);
}

export function handleRelayUpgrade(req: Request, path: string, upgrade: (req: Request, options: { data: RelaySocketData; headers?: Record<string, string> }) => boolean, deps: RelayDeps, fallbackIp: string): Response | undefined {
  if (new URL(req.url).pathname !== path) return undefined;
  const origin = req.headers.get("Origin");
  const sameOrigin = originAllowed(origin, deps.appOrigin);
  const allowedCrossOrigin = !sameOrigin && (deps.isAllowedClientOrigin?.(origin) ?? false);
  if (!sameOrigin && !allowedCrossOrigin) {

    console.warn(`relay: rejected bad origin ${origin} (expected ${deps.appOrigin})`);
    return new Response("bad origin", { status: 403 });
  }

  const extracted = tokenFromRequest(req, sameOrigin);
  const token = extracted?.token ?? null;
  const ip = clientIp(req.headers, fallbackIp);
  const session = token ? deps.sessionByToken(token) : null;

  if (allowedCrossOrigin && !session) {
    console.warn(token ? "relay: rejected invalid cross-origin token" : "relay: rejected unauthenticated cross-origin upgrade");
    return new Response("authentication required", { status: 401 });
  }

  if (!session && deps.mode === "private_workspace") {
    console.warn(token ? "relay: rejected stale session token" : "relay: rejected unauthenticated upgrade");
    return new Response("authentication required", { status: 401 });
  }

  if (!session) {
    if (token) console.warn("relay: stale session token, connecting as guest");
    const ok = upgrade(req, { data: { tokenHash: "", nick: "", ip, awaitingAuthenticate: false, guest: true } });
    return ok ? undefined : new Response("upgrade failed", { status: 400 });
  }
  const data: RelaySocketData = { tokenHash: session.tokenHash, nick: session.nick, ip, awaitingAuthenticate: false };
  const options: { data: RelaySocketData; headers?: Record<string, string> } = { data };
  if (extracted?.protocol) options.headers = { "Sec-WebSocket-Protocol": extracted.protocol };
  const ok = upgrade(req, options);
  return ok ? undefined : new Response("upgrade failed", { status: 400 });
}

export const REFUSED_TEXT = "That message has a word this workspace doesn't allow.";

function clientLine(line: string): { tags: Record<string, string>; command: string; params: string[]; text: string } {
  let rest = line;
  const tags: Record<string, string> = {};
  if (rest.startsWith("@")) {
    const space = rest.indexOf(" ");
    for (const pair of rest.slice(1, space < 0 ? undefined : space).split(";")) {
      const at = pair.indexOf("=");
      tags[at < 0 ? pair : pair.slice(0, at)] = at < 0 ? "" : pair.slice(at + 1);
    }
    rest = space < 0 ? "" : rest.slice(space + 1).trimStart();
  }
  const colon = rest.indexOf(" :");
  const head = (colon < 0 ? rest : rest.slice(0, colon)).split(" ").filter(Boolean);
  return { tags, command: (head[0] || "").toUpperCase(), params: head.slice(1), text: colon < 0 ? "" : rest.slice(colon + 2) };
}

const fail = (target: string, cid: string) => `FAIL PRIVMSG CONTENT_REFUSED ${target || "*"} ${cid || "*"} :${REFUSED_TEXT}`;

export function screenLines(lines: string[], data: Pick<RelaySocketData, "batches">, blocked: (text: string) => boolean = hasBlockedWord): { forward: string[]; replies: string[] } {
  const forward: string[] = [];
  const replies: string[] = [];
  const batches = data.batches ??= new Map();
  for (const line of lines) {
    const parts = clientLine(line);
    const opener = parts.params[0] || "";
    if (parts.command === "BATCH" && opener.startsWith("+") && parts.params[1] === "draft/multiline") {

      if (batches.size < 8) batches.set(opener.slice(1), { lines: [line], texts: [], target: parts.params[2] || "*", cid: parts.tags["+slirc/cid"] || "*" });
      continue;
    }
    const closing = parts.command === "BATCH" && opener.startsWith("-") ? batches.get(opener.slice(1)) : undefined;
    if (closing) {
      batches.delete(opener.slice(1));
      if (blocked(closing.texts.join("\n")) || blocked(closing.texts.join(""))) replies.push(fail(closing.target, closing.cid));
      else forward.push(...closing.lines, line);
      continue;
    }
    const message = parts.command === "PRIVMSG" || parts.command === "NOTICE";
    const batch = parts.tags.batch ? batches.get(parts.tags.batch) : undefined;
    if (batch) {
      if (batch.lines.length < 1000) { batch.lines.push(line); if (message) batch.texts.push(parts.text); }
      continue;
    }
    if (message && blocked(parts.text)) {
      replies.push(fail(parts.params[0] || "*", parts.tags["+slirc/cid"] || "*"));
      continue;
    }
    forward.push(line);
  }
  return { forward, replies };
}

async function defaultConnect(host: string, port: number, onData: (chunk: Buffer) => void, onEnd: () => void) {
  const sock = await Bun.connect({
    hostname: host,
    port,
    socket: {
      data(_sock, chunk) { onData(Buffer.from(chunk)); },
      close() { onEnd(); },
      error() { onEnd(); },
    },
  });
  return { write: (line: string) => { try { sock.write(line); } catch {} }, end: () => { try { sock.end(); } catch {} } };
}

export function relayWebsocketHandlers(deps: RelayDeps) {
  const connect = deps.connectSocket || defaultConnect;
  return {
    open(ws: MinimalSocket & { send: (data: string) => void }) {
      if (!ws.data.guest) trackSocket(ws.data.tokenHash, ws);

      const decoder = new TextDecoder("utf-8");
      let pending = "";
      ws.data.tcp = connect(
        deps.ergoHost,
        deps.ergoPort,
        (chunk) => {
          pending += decoder.decode(chunk, { stream: true });

          const holdsCr = pending.endsWith("\r");
          const complete = holdsCr ? pending.slice(0, -1) : pending;
          const lines = complete.split(/\r\n|\r|\n/);
          pending = (lines.pop() ?? "") + (holdsCr ? "\r" : "");
          for (const line of lines) {
            try { ws.send(line + "\r\n"); } catch {}
            if (!ws.data.guest) { try { deps.onLine?.(line); } catch {} }
          }
        },
        () => { try { ws.close(); } catch {} },
      ).then((sock) => {
        if (deps.webircPass) sock.write(sanitizeLine(webircLine(deps.webircPass, ws.data.ip, ws.data.ip)) + "\r\n");
        return sock;
      }).catch((err) => {

        try { ws.close(1011, "ergo unreachable"); } catch {}
        throw err;
      });
    },
    message(ws: MinimalSocket, raw: string | Buffer) {
      const tcp = ws.data.tcp;
      if (!tcp) return;
      const all = String(raw).split(/\r?\n/).map(sanitizeLine).filter(Boolean);

      if (ws.data.guest && all.some((line) => /^AUTHENTICATE\b/i.test(line))) {
        try { (ws as MinimalSocket & { send: (data: string) => void }).send(":slirc 904 * :SASL authentication failed\r\n"); } catch {}
      }
      const lines = ws.data.guest ? all.filter((line) => !/^AUTHENTICATE\b/i.test(line)) : all.map((line) => rewriteAuthenticateLine(line, ws.data, deps.ircPasswordFor));
      const { forward, replies } = screenLines(lines, ws.data);
      for (const reply of replies) { try { (ws as MinimalSocket & { send: (data: string) => void }).send(reply + "\r\n"); } catch {} }
      tcp.then((sock) => { for (const line of forward) sock.write(sanitizeLine(line) + "\r\n"); }).catch(() => {});
    },
    close(ws: MinimalSocket) {
      if (!ws.data.guest) untrackSocket(ws.data.tokenHash, ws);
      ws.data.tcp?.then((sock) => sock.end()).catch(() => {});
    },
  };
}
