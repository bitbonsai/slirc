import { conversationId, foldIdentifier, scopeKey } from "@client/model.ts";
import { ClientDatabase } from "@client/db.ts";
import { cachedDirectIsAuthorized } from "@client/access.ts";
import { noteUserActivity } from "@client/search-index.ts";
import { isAgentNick } from "@client/agent-roster.ts";
import type { createNavigation } from "@client/navigation.ts";
import type { RuntimeState } from "@client/core/runtime-state.ts";
import type { ClientState } from "@client/client-state.ts";

export interface DirectMessagesDeps {
  state: Pick<RuntimeState, "authorized" | "currentScope" | "db" | "directories" | "navIntent" | "pendingDms" | "roomId" | "scope" | "stopped">;
  ui: Pick<ClientState, "account" | "accountIds" | "agentProfiles" | "contacts" | "directBusy" | "directs" | "error" | "pendingDm" | "pendingDmError" | "pendingDmState" | "pendingDmVersion">;
  nav: ReturnType<typeof createNavigation>;
  connect: () => Promise<void>;
  openProfile: () => void;
  refreshDrafts: (expectedDb?: ClientDatabase | null) => Promise<void>;
}

export function createDirectMessages(deps: DirectMessagesDeps) {
  const { state: rs, ui, nav, connect, openProfile, refreshDrafts } = deps;

  const dmPeerIds = new Map<string, string>();

  const provisioning = new Map<string, Promise<void>>();

  function peerAccountIdFor(nick: string): string | undefined {
    return dmPeerIds.get(foldIdentifier(nick)) ?? ui.accountIds[foldIdentifier(nick)];
  }

  function pendingIdForNick(nick: string): string | null {
    for (const [id, entry] of rs.pendingDms) if (foldIdentifier(entry.nick) === foldIdentifier(nick)) return id;
    return null;
  }

  function pendingDirectRows(): { nick: string; channel: string; conversationId: string; pending: true }[] {
    const rows: { nick: string; channel: string; conversationId: string; pending: true }[] = [];
    for (const [id, entry] of rs.pendingDms) {
      if (rs.directories.has(id)) { rs.pendingDms.delete(id); continue; }
      rows.push({ nick: entry.nick, channel: "", conversationId: id, pending: true });
    }
    return rows;
  }

  function contactList(): string[] {
    void ui.pendingDmVersion;
    const moved = new Set([...rs.pendingDms.values()].map((entry) => foldIdentifier(entry.nick)));
    return ui.contacts.filter((nick: string) => !moved.has(foldIdentifier(nick)) && !isAgentNick(ui.agentProfiles, nick));
  }

  function isLocallyEnqueueable(id: string): boolean {
    return rs.directories.has(id) || rs.pendingDms.has(id);
  }

  function refreshPendingUi(): void {
    for (const id of [...rs.pendingDms.keys()]) if (rs.directories.has(id)) rs.pendingDms.delete(id);
    ui.pendingDmVersion += 1;
    const entry = rs.roomId ? rs.pendingDms.get(rs.roomId) : undefined;
    ui.pendingDm = !!entry;
    ui.pendingDmState = entry?.state ?? "";
    ui.pendingDmError = entry?.error ?? "";
  }

  function ensurePendingDirect(nick: string): string | null {
    const accountId = peerAccountIdFor(nick);
    if (!accountId) return null;
    const id = conversationId("dm", accountId);
    if (rs.directories.has(id)) return null;
    if (!rs.pendingDms.has(id)) rs.pendingDms.set(id, { nick, accountId, state: "provisioning" });
    refreshPendingUi();
    return id;
  }

  async function restorePendingDirects(targetDb: ClientDatabase): Promise<void> {
    const nickById = new Map(Object.entries(ui.accountIds).map(([nick, id]: [string, any]) => [String(id), nick]));
    const contacts = new Set((ui.contacts as string[]).map((nick) => foldIdentifier(nick)));
    try {
      const [drafts, operations] = await Promise.all([targetDb.drafts.toArray(), targetDb.operations.toArray()]);
      if (rs.db !== targetDb || rs.stopped || !rs.scope || rs.currentScope !== scopeKey(targetDb.scope)) return;
      const candidates = new Set([...drafts.filter((draft) => !!draft.text.trim()).map((draft) => draft.conversationId),
        ...operations.filter((operation) => operation.kind === "text" && operation.state !== "confirmed").map((operation) => operation.conversationId)]);
      for (const id of candidates) {
        if (rs.directories.has(id)) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(id); } catch { continue; }
        if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== "dm" || typeof parsed[1] !== "string") continue;
        const nick = nickById.get(parsed[1]);
        if (!nick || !contacts.has(foldIdentifier(nick))) continue;
        if (!rs.pendingDms.has(id)) rs.pendingDms.set(id, { nick, accountId: parsed[1], state: "provisioning" });
      }
      refreshPendingUi();
      await refreshDrafts(targetDb);
    } catch { }
  }

  function retryPendingDirect(): void {
    const id = rs.roomId;
    const entry = id ? rs.pendingDms.get(id) : undefined;
    if (!id || !entry || entry.state !== "failed") return;
    entry.state = "provisioning"; entry.error = undefined;
    refreshPendingUi();
    void provisionDirect(entry.nick, id);
  }

  function provisionDirect(nick: string, id: string): Promise<void> {
    const active = provisioning.get(id);
    if (active) return active;
    const request = runProvisionDirect(nick, id);
    provisioning.set(id, request);
    void request.finally(() => { if (provisioning.get(id) === request) provisioning.delete(id); });
    return request;
  }

  async function runProvisionDirect(nick: string, id: string): Promise<void> {
    const requestingScope = rs.currentScope;
    ui.directBusy = ui.directBusy || nick;
    try {
      const response = await fetch(`/api/dms/${encodeURIComponent(nick)}`, { method: "POST", credentials: "same-origin" });
      const body = await response.json().catch(() => ({}));
      if (rs.currentScope !== requestingScope || rs.stopped) return;
      if (!response.ok) throw new Error(body.error || `Could not open DM (${response.status})`);
      await connect();
      if (rs.currentScope !== requestingScope || rs.stopped) return;
      const available = ui.directs.find((item: { nick: string }) => foldIdentifier(item.nick) === foldIdentifier(nick));
      if (!available) throw new Error("The server did not authorize this direct message.");
      rs.pendingDms.delete(id);
    } catch (error) {
      if (rs.currentScope !== requestingScope || rs.stopped) return;
      const entry = rs.pendingDms.get(id);
      if (entry) { entry.state = "failed"; entry.error = error instanceof Error ? error.message : "Could not open DM."; }
    } finally {
      if (ui.directBusy === nick) ui.directBusy = "";
      refreshPendingUi();
    }
  }

  async function openDirect(nick: string, deliberate = false): Promise<void> {
    if (ui.account && foldIdentifier(nick) === foldIdentifier(ui.account)) { openProfile(); return; }

    noteUserActivity();
    const direct = ui.directs.find((item: { nick: string }) => foldIdentifier(item.nick) === foldIdentifier(nick));

    if (direct && cachedDirectIsAuthorized(direct, rs.authorized)) { rs.navIntent += 1; nav.open({ kind: "dm", nick: direct.nick }); return; }
    const known = !!direct || ui.contacts.some((contact: string) => foldIdentifier(contact) === foldIdentifier(nick));
    if (!known && !deliberate) return;

    const existing = pendingIdForNick(nick);
    if (existing) {
      rs.navIntent += 1;
      nav.open({ kind: "dm", nick });
      const entry = rs.pendingDms.get(existing)!;
      if (entry.state === "failed") {
        entry.state = "provisioning"; entry.error = undefined;
        refreshPendingUi();
      }
      if (entry.state === "provisioning") {
        return provisionDirect(entry.nick, existing);
      }
      return;
    }

    if (!direct && known) {
      const accountId = peerAccountIdFor(nick);
      if (accountId) {
        const id = ensurePendingDirect(nick);
        if (id) {
          rs.navIntent += 1;
          nav.open({ kind: "dm", nick });
          return provisionDirect(nick, id);
        }
      }
    }
    if (ui.directBusy) return;
    const intent = ++rs.navIntent;
    const requestingScope = rs.currentScope;
    ui.directBusy = nick; ui.error = "";
    try {
      const response = await fetch(`/api/dms/${encodeURIComponent(nick)}`, { method: "POST", credentials: "same-origin" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Could not open DM (${response.status})`);
      if (rs.currentScope !== requestingScope || rs.stopped) return;

      await connect();
      if (rs.currentScope !== requestingScope || rs.stopped) return;
      const available = ui.directs.find((item: { nick: string }) => foldIdentifier(item.nick) === foldIdentifier(nick));
      if (!available) throw new Error("The server did not authorize this direct message.");

      if (rs.navIntent !== intent) return;
      nav.open({ kind: "dm", nick: available.nick });
    } catch (error) {
      if (rs.navIntent === intent && rs.currentScope === requestingScope && !rs.stopped) ui.error = error instanceof Error ? error.message : "Could not open DM.";
    } finally { if (ui.directBusy === nick) ui.directBusy = ""; }
  }

  return { dmPeerIds, provisioning, peerAccountIdFor, pendingIdForNick, pendingDirectRows, contactList, isLocallyEnqueueable, ensurePendingDirect, restorePendingDirects, retryPendingDirect, provisionDirect, openDirect };
}
