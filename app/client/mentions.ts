import { foldIdentifier } from "./model.ts";
import { matchRank } from "../shared/match.ts";

const MENTION_TOKEN_RE = /(?:^|\s)@([^\s@]*)$/;
const CHANNEL_TOKEN_RE = /(?:^|\s)#([a-z0-9_-]*)$/i;

export function mentionToken(text: string, caret = text.length): { query: string; start: number } | null {
  const match = MENTION_TOKEN_RE.exec(text.slice(0, Math.max(0, Math.min(caret, text.length))));
  if (!match) return null;
  return { query: match[1], start: match.index + match[0].lastIndexOf("@") };
}

export function channelToken(text: string, caret = text.length): { query: string; start: number } | null {
  const match = CHANNEL_TOKEN_RE.exec(text.slice(0, Math.max(0, Math.min(caret, text.length))));
  if (!match) return null;
  return { query: match[1]!, start: match.index + match[0].lastIndexOf("#") };
}

export interface ChannelCandidate {
  wireTarget: string;
  label?: string;
  icon?: string;
  activeGroup?: boolean;
}

export function channelCandidates<T extends ChannelCandidate>(query: string, channels: readonly T[]): T[] {
  const seen = new Set<string>();
  const found: { item: T; rank: number }[] = [];
  for (const item of channels) {
    const key = foldIdentifier(item.wireTarget);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const bare = item.wireTarget.replace(/^#/, "");
    const rank = matchRank(query, bare, item.label);
    if (rank) found.push({ item, rank });
  }
  return found
    .sort((a, b) => b.rank - a.rank || Number(!!b.item.activeGroup) - Number(!!a.item.activeGroup) || a.item.wireTarget.localeCompare(b.item.wireTarget))
    .slice(0, 8)
    .map((entry) => entry.item);
}

const INVITE_TOKEN_RE = /^\/invite\s+@?([A-Za-z0-9_-]*)$/i;

export function inviteAtOnly(text: string): boolean {
  return /^\/invite\s+@$/i.test(text);
}

export function inviteToken(text: string): string | null {
  return INVITE_TOKEN_RE.exec(text)?.[1] ?? null;
}

export function inviteCandidates(results: readonly string[], exclude: readonly string[]): string[] {
  const skip = new Set(exclude.map((nick) => foldIdentifier(nick)));
  return results.filter((nick) => !skip.has(foldIdentifier(nick))).slice(0, 8);
}

export function mentionCandidates(query: string, members: readonly string[], contacts: readonly string[], keep: (nick: string) => boolean = () => true, nameOf: (nick: string) => string = () => ""): string[] {
  const seen = new Set<string>();
  const found: { nick: string; rank: number }[] = [];
  for (const nick of [...members, ...contacts]) {
    const key = foldIdentifier(nick);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const rank = matchRank(query, nick, nameOf(nick));
    if (rank && keep(nick)) found.push({ nick, rank });
  }
  return found.sort((a, b) => b.rank - a.rank).slice(0, 8).map((entry) => entry.nick);
}
