import { parseDuration } from "./duration.ts";

export type ParsedPoll = { question: string; options: string[]; closesAt: number | null; named: boolean; multi?: boolean };

export type PollDraft = { question: string; options: string[]; closesIn: number | null; named: boolean };
export type PollRefusal = { error: string; draft: PollDraft; field: "question" | "options" | "closes"; index?: number };

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;

export const MAX_QUESTION = 200;
export const MAX_OPTION = 80;

export const LINE_BYTES = 340;
export const MAX_QUESTION_BYTES = 280;
export const MAX_OPTION_BYTES = 200;

export const DEFAULT_SPAN_MS = 7 * 86_400_000;
export const MAX_SPAN_MS = 30 * 86_400_000;

export const POLL_EXAMPLE = "Lunch? pizza, sushi, tacos";

const encoder = new TextEncoder();
export const bytes = (text: string) => encoder.encode(text).length;

export const CONTROL = /[\u0000-\u001f\u007f]/;

const longQuestion = (question: string) => question.length > MAX_QUESTION || bytes(question) > MAX_QUESTION_BYTES;
const longOption = (option: string) => option.length > MAX_OPTION || bytes(option) > MAX_OPTION_BYTES;

export function sizeError(question: string, options: string[]): string | null {
  if (longQuestion(question)) return `Keep the question under ${MAX_QUESTION} characters.`;
  if (options.some(longOption)) return `Keep each option under ${MAX_OPTION} characters.`;
  return null;
}

export type PollIntent = { kind: "help" | "results" | "close" } | { kind: "vote"; option: number } | { kind: "create"; text: string };
export function pollIntent(request: string): PollIntent {
  const command = request.trim();
  if (!command || /^help$/i.test(command)) return { kind: "help" };
  if (/^(results?|tally|status)$/i.test(command)) return { kind: "results" };
  if (/^(close|end|finish)$/i.test(command)) return { kind: "close" };
  const ballot = command.match(/^#?(\d{1,2})\.?$/);
  if (ballot) return { kind: "vote", option: Number(ballot[1]) };
  return { kind: "create", text: command };
}

function stripFlags(input: string): { body: string; closesIn: number | null; named: boolean; badDuration: boolean } {
  let body = input.trim();
  let closesIn: number | null = null;
  let named = false;
  let badDuration = false;
  for (let pass = 0; pass < 2; pass++) {
    const namedMatch = body.match(/\s+named$/i);
    if (namedMatch && !named) {
      named = true;
      body = body.slice(0, namedMatch.index).trim();
      continue;
    }
    const forMatch = body.match(/\s+for\s+(\d{1,4}\s*[a-z]+)$/i);
    if (forMatch && closesIn === null) {
      const span = parseDuration(forMatch[1]!);
      if (span === null) badDuration = true;
      else closesIn = span;
      body = body.slice(0, forMatch.index).trim();
    }
  }
  return { body, closesIn, named, badDuration };
}

function splitOptions(text: string): string[] {
  const parts = text.includes(",") ? text.split(",") : text.split(/\s+or\s+/i);
  return parts.map((part) => part.trim().replace(/[?.!]+$/, "").trim()).filter(Boolean);
}

export function parsePoll(input: string, now = Date.now()): ParsedPoll | PollRefusal {
  const { body, closesIn, named, badDuration } = stripFlags(input);
  const mark = body.indexOf("?");
  let question = body;
  let optionText = body;
  if (mark !== -1 && mark < body.length - 1) {
    question = body.slice(0, mark + 1).trim();
    optionText = body.slice(mark + 1).trim();
  }
  const options = body ? splitOptions(optionText) : [];

  const split = optionText !== question;
  const draft: PollDraft = { question, options: split || options.length >= MIN_OPTIONS ? options : [], closesIn, named };
  const refuse = (error: string, field: PollRefusal["field"], index?: number): PollRefusal => ({ error, draft, field, ...(index === undefined ? {} : { index }) });
  if (badDuration) return refuse("I did not understand that duration. Try for 30m, for 2h, or for 1d.", "closes");
  if (closesIn !== null && (closesIn < 60_000 || closesIn > MAX_SPAN_MS)) return refuse("A poll can run from 1 minute to 30 days.", "closes");
  if (!body) return refuse("Give me a question and at least two options.", "question");
  if (options.length < MIN_OPTIONS) return refuse(`A poll needs at least ${MIN_OPTIONS} options, separated by commas or "or".`, "options", draft.options.length);
  if (options.length > MAX_OPTIONS) return refuse(`A poll can have at most ${MAX_OPTIONS} options.`, "options", MAX_OPTIONS);
  const seen = options.map((option) => option.toLowerCase());
  const repeat = seen.findIndex((option, index) => seen.indexOf(option) !== index);
  if (repeat !== -1) return refuse("Each option has to be different.", "options", repeat);
  const tooBig = sizeError(question, options);
  if (tooBig) return longQuestion(question) ? refuse(tooBig, "question") : refuse(tooBig, "options", options.findIndex(longOption));
  return { question, options, closesAt: now + (closesIn ?? DEFAULT_SPAN_MS), named };
}
