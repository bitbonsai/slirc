import "./fixture.ts";

import { expect, test } from "bun:test";
import { resolveDevNick } from "../src/http/session.ts";

test("DEV_IRC_NICK is refused outside local dev", () => {
  expect(() => resolveDevNick("bitbonsai", false)).toThrow("DEV_IRC_NICK is only allowed in local dev");
  expect(resolveDevNick("", false)).toBeNull();
  expect(resolveDevNick(undefined, false)).toBeNull();
});

test("DEV_IRC_NICK is accepted when local dev links are enabled", () => {
  expect(resolveDevNick(" bitbonsai ", true)).toBe("bitbonsai");
});
