import { type Message } from "@client/model.ts";

export const RECALL_LIMIT = 50;

export function sentTexts(messages: readonly Message[], account: string): string[] {
  const me = account.toLowerCase();
  const replaced = new Set(messages.map((message) => message.replaces).filter(Boolean));
  const texts: string[] = [];
  for (const message of messages) {
    if (message.authorAccount.toLowerCase() !== me || message.deleted || message.notice || message.poll) continue;
    if (message.serverId && replaced.has(message.serverId)) continue;
    const text = message.text.trim();
    if (text && texts.at(-1) !== text) texts.push(text);
  }
  return texts.slice(-RECALL_LIMIT);
}

export interface Recall { index: number; saved: string }

export function recallStep(entries: readonly string[], state: Recall | null, direction: -1 | 1, current: string): { state: Recall | null; text: string } | null {
  if (!entries.length) return null;
  if (!state) {
    if (direction === 1) return null;
    const index = entries.length - 1;
    return { state: { index, saved: current }, text: entries[index]! };
  }
  const index = state.index + direction;
  if (index < 0) return null;
  if (index >= entries.length) return { state: null, text: state.saved };
  return { state: { index, saved: state.saved }, text: entries[index]! };
}
