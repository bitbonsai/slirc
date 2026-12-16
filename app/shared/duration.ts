export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const YEAR = 365 * DAY;

export const UNIT = "s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|y|yr|yrs|year|years";
const SPANS: Record<string, number> = { s: SECOND, m: MINUTE, h: HOUR, d: DAY, y: YEAR };
export const spanMs = (unit: string) => SPANS[unit[0]!.toLowerCase()] ?? MINUTE;

export function parseDuration(input: string): number | null {
  const match = input.trim().match(new RegExp(`^(\\d{1,4})\\s*(${UNIT})$`, "i"));
  return match ? Number(match[1]) * spanMs(match[2]!) : null;
}
