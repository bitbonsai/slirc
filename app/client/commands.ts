import { type CompanionLink } from "../shared/companions.ts";

export interface SlashCommand {
  name: string;
  description: string;

  argument: boolean;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "call", description: "Start a call in this DM", argument: false },
  { name: "giphy", description: "Find and send a GIF", argument: true },
  { name: "help", description: "Browse help commands", argument: false },
  { name: "leave", description: "Sign out on this device", argument: false },
  { name: "me", description: "Send an action", argument: true },
  { name: "mono", description: "Switch messages between system font and monospace", argument: false },
  { name: "msg", description: "Open a direct message", argument: true },
  { name: "invite", description: "Invite someone to this channel", argument: true },
  { name: "poll", description: "Start a poll or vote in one", argument: true },
  { name: "kick", description: "Remove someone from this channel (admins)", argument: true },
  { name: "remind", description: "Ask the room's remind helper", argument: true },
  { name: "reconnect", description: "Reconnect to IRC", argument: false },
  { name: "threads", description: "Start a thread from the latest message", argument: true },
  { name: "whois", description: "Look up a person", argument: true },
];

const BY_NAME = new Map(SLASH_COMMANDS.map((command) => [command.name, command]));

export interface SlashInput {
  name: string;
  argument: string;
}

export function parseSlash(text: string): SlashInput | null {
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return { name: match[1]!.toLowerCase(), argument: (match[2] ?? "").trim() };
}

export function slashCommand(name: string): SlashCommand | undefined {
  return BY_NAME.get(name.toLowerCase());
}

export function slashSuggestions(text: string, hidden: readonly string[] = [], extra: readonly SlashCommand[] = []): SlashCommand[] {
  if (!text.startsWith("/") || /\s/.test(text)) return [];
  const query = text.slice(1).toLowerCase();
  return [...SLASH_COMMANDS, ...extra].filter((command) => command.name.startsWith(query) && !hidden.includes(command.name));
}

export function companionCommands(companions: readonly CompanionLink[]): SlashCommand[] {
  const taken = new Set(SLASH_COMMANDS.map((command) => command.name));
  return companions
    .filter((companion) => companion.slashCommand && !taken.has(companion.slashCommand))
    .map((companion) => ({ name: companion.slashCommand!, description: `Open ${companion.label}`, argument: false }));
}

// /remind and /poll talk to their helpers; an instance that does not run the helper does not offer

export function hiddenCommands(helpers: readonly string[], isAdmin = false): string[] {
  return [...(helpers.includes("remind") ? [] : ["remind"]), ...(helpers.includes("poll") ? [] : ["poll"]), ...(isAdmin ? [] : ["kick"])];
}

export function parseKick(argument: string): { nick: string; reason: string } {
  const [rawNick = "", ...rest] = argument.trim().split(/\s+/);
  return { nick: rawNick.replace(/^@/, ""), reason: rest.join(" ").trim() };
}

export function kickNotice(nick: string, channel: string, reason: string): string {
  return `removed ${nick} from ${channel}${reason ? `: ${reason}` : ""}`;
}

export function slashSelection(command: SlashCommand): string {
  return command.argument ? `/${command.name} ` : `/${command.name}`;
}

export function unknownCommandMessage(name: string): string {
  return `Unknown command: /${name}. Type / for the list.`;
}

export function commandHelpText(): string {
  return SLASH_COMMANDS.map((command) => `/${command.name} — ${command.description}`).join("\n");
}

if (import.meta.main) {
  const assert = (condition: unknown, message: string): void => { if (!condition) throw new Error(message); };
  assert(slashSuggestions("/g").map((c) => c.name).join(",") === "giphy", "/g must list only giphy");
  assert(slashSuggestions("/giphy x").length === 0, "a spaced command closes the list");
  assert(slashSelection(BY_NAME.get("giphy")!) === "/giphy ", "argument command fills with a space");
  assert(parseSlash("/help")?.name === "help", "help parses");
  assert(parseSlash("/giphy cats")?.argument === "cats", "argument parses");
  assert(parseSlash("/shrug")?.name === "shrug" && !BY_NAME.has("shrug"), "unknown names still parse so they can error");
  console.log("commands self-check ok");
}
