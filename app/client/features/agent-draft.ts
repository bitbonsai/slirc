import { foldIdentifier, type Draft } from "@client/model.ts";
import { randomId } from "@client/protocol.ts";
import { type StickyNote } from "@client/reminder-notice.ts";
import { type Composer } from "@client/drafts.ts";

const STICKY_PREFIX = "agent-draft:";

export function mergeAgentDraft(current: string, incoming: string): string {
  if (!current.trim()) return incoming;
  if (current.includes(incoming)) return current;
  return `${current.trimEnd()}\n\n${incoming}`;
}

export interface AgentDraftDeps {
  state: { roomId: string | null; composer: Composer | null; composerTextByConversation: Map<string, string> };
  ui: { composer: unknown; stickies: StickyNote[]; directs: { nick: string; channel: string }[] };

  conversationIdForDm: (channel: string) => string;

  store: () => { get(id: string): Promise<Draft | undefined>; put(draft: Draft): Promise<void> } | null;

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

  async function place(id: string, incoming: string, store: NonNullable<ReturnType<AgentDraftDeps["store"]>>): Promise<boolean> {
    if (rs.roomId === id && rs.composer) {
      const current = rs.composer.text;
      const next = mergeAgentDraft(current, incoming);
      if (next !== current) { rs.composer.edit(next); ui.composer = next; deps.resizeComposer(); }
      return !!current.trim();
    }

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
