// An owner's agent left a draft in one of the owner's DMs (POST /api/agent/session/owner-dms/:nick/draft).
// It lands in that DM's composer draft and is never sent: the owner opens the DM, edits it and
// presses Enter. A draft the owner is already typing stays on top; the agent's text goes below it.
import { foldIdentifier, type Draft } from "@client/model.ts";
import { randomId } from "@client/protocol.ts";
import { type StickyNote } from "@client/reminder-notice.ts";
import { type Composer } from "@client/drafts.ts";

const STICKY_PREFIX = "agent-draft:";

/** The owner's text first, the agent's draft below it. The same draft twice (two tabs) changes nothing. */
export function mergeAgentDraft(current: string, incoming: string): string {
  if (!current.trim()) return incoming;
  if (current.includes(incoming)) return current;
  return `${current.trimEnd()}\n\n${incoming}`;
}

export interface AgentDraftDeps {
  state: { roomId: string | null; composer: Composer | null; composerTextByConversation: Map<string, string> };
  ui: { composer: unknown; stickies: StickyNote[]; directs: { nick: string; channel: string }[] };
  /** The conversation id of the DM on this wire channel, or "" when this tab doesn't hold it yet. */
  conversationIdForDm: (channel: string) => string;
  /** The drafts store this tab writes to; null while signed out. */
  store: () => { get(id: string): Promise<Draft | undefined>; put(draft: Draft): Promise<void> } | null;
  /** Re-read the conversation list once, for a DM this tab doesn't list yet. */
  refresh: () => Promise<void>;
  onScreen: (conversationId: string) => boolean;
  label: (agentNick: string) => string;
  hint: (text: string) => void;
  resizeComposer: () => void;
  openDraft: (conversationId: string) => void;
}

export function createAgentDraft(deps: AgentDraftDeps) {
  const { state: rs, ui } = deps;
  const idFor = (nick: string) => {
    const direct = ui.directs.find((item) => foldIdentifier(item.nick) === foldIdentifier(nick));
    return direct ? deps.conversationIdForDm(direct.channel) : "";
  };

  async function receive(data: { agent: string; nick: string; text: string }): Promise<void> {
    let id = idFor(data.nick);
    if (!id) { await deps.refresh().catch(() => {}); id = idFor(data.nick); }
    const store = deps.store();
    if (!id || !store) return;
    const kept = await place(id, data.text, store);
    const text = `${deps.label(data.agent)} left a draft for ${data.nick}${kept ? ", below yours" : ""}`;
    if (deps.onScreen(id)) { deps.hint(text); return; }
    const sticky = `${STICKY_PREFIX}${foldIdentifier(data.nick)}`;
    ui.stickies = [{ id: sticky, text, action: "Open", conversationId: id }, ...ui.stickies.filter((item) => item.id !== sticky)];
  }

  // True when the owner already had text there, which stays on top.
  async function place(id: string, incoming: string, store: NonNullable<ReturnType<AgentDraftDeps["store"]>>): Promise<boolean> {
    if (rs.roomId === id && rs.composer) {
      const current = rs.composer.text;
      const next = mergeAgentDraft(current, incoming);
      if (next !== current) { rs.composer.edit(next); ui.composer = next; deps.resizeComposer(); }
      return !!current.trim();
    }
    // Text typed here earlier wins over storage when the DM opens again, so update both.
    const cached = rs.composerTextByConversation.get(id);
    const current = cached ?? (await store.get(id))?.text ?? "";
    const next = mergeAgentDraft(current, incoming);
    if (cached !== undefined) rs.composerTextByConversation.set(id, next);
    if (next !== current) await store.put({ conversationId: id, revision: randomId(), text: next, updatedAt: Date.now() });
    return !!current.trim();
  }

  function open(id: string): boolean {
    if (!id.startsWith(STICKY_PREFIX)) return false;
    const item = ui.stickies.find((entry) => entry.id === id);
    ui.stickies = ui.stickies.filter((entry) => entry.id !== id);
    if (item) deps.openDraft(item.conversationId);
    return true;
  }

  function dismiss(id: string): boolean {
    if (!id.startsWith(STICKY_PREFIX)) return false;
    ui.stickies = ui.stickies.filter((entry) => entry.id !== id);
    return true;
  }

  return { receive, open, dismiss };
}
