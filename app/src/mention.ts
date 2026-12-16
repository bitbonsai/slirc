const escape = (nick: string) => nick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function matchesMention(text: string, nick: string) {
  return new RegExp(`(^|[^A-Za-z0-9_])@?${escape(nick)}(?=$|[^A-Za-z0-9_])`, "i").test(text);
}

export function matchesAtMention(text: string, nick: string) {
  return new RegExp(`(^|[^A-Za-z0-9_])@${escape(nick)}(?=$|[^A-Za-z0-9_])`, "i").test(text);
}

export function afterNick(text: string, nick: string): string {
  const match = text.match(new RegExp(`@?${escape(nick)}\\b[:,]?\\s*(?:me\\b[:,]?\\s*)?`, "i"));
  return match ? text.slice((match.index || 0) + match[0].length).trim() : text.trim();
}
