import "./fixture.ts";

import { describe, expect, test } from "bun:test";
import { db } from "../src/db.ts";
import { answerFromDocs, corpus, docsUrl, loadDocs, plainRelativeLinks, searchDocs } from "../src/help-docs.ts";

describe("docs corpus", () => {
  test("loads every guide with a title and a lead chunk", () => {
    const chunks = loadDocs();
    const docs = new Set(chunks.map((chunk) => chunk.doc));
    expect(docs.has("channels")).toBe(true);
    expect(docs.has("bots")).toBe(true);
    expect(docs.has("download")).toBe(true);
    for (const chunk of chunks) {
      expect(chunk.title.length).toBeGreaterThan(0);
      expect(chunk.text).not.toContain("crumb:");
      expect(chunk.text).not.toContain("{{host}}");
    }
    const clientChunks = chunks.filter((chunk) => chunk.doc === "clients").map((chunk) => chunk.text).join("\n");
    const botChunks = chunks.filter((chunk) => chunk.doc === "bots").map((chunk) => chunk.text).join("\n");
    expect(clientChunks).toContain("app.example.test");
    expect(botChunks).toContain("app.example.test");
    expect(clientChunks).not.toContain("app.slirc.org");
    expect(botChunks).not.toContain("app.slirc.org");
  });

  test("answers point at the right guide", () => {
    const cases: [string, string][] = [
      ["how do invite links work?", "channels"],
      ["how do I turn notifications off on my phone?", "notifications"],
      ["what is a bot and how do I invite one?", "bots"],
      ["how do threads work", "threads"],
      ["can I pair a coding agent?", "agents"],
      ["how do I change my profile picture?", "getting-started"],
    ];
    for (const [question, doc] of cases) {
      expect(searchDocs(question)[0]?.doc, question).toBe(doc);
    }
  });

  test("says nothing when the docs say nothing", () => {
    expect(searchDocs("zzzz")).toEqual([]);
    expect(searchDocs("")).toEqual([]);
  });
});

describe("docs answers", () => {
  test("quotes the guide section that answers the question", async () => {
    const answer = await answerFromDocs("how do invites work?");
    expect(answer.kind).toBe("answer");
    expect(answer.source).toBe(`${docsUrl()}/channels#invite-only-channels`);
    expect(answer.text.length).toBeGreaterThan(40);
  });

  test.each([
    ["chatter", "zzzz"],
    // "today" appears once in about.md, so this used to answer with that passage.
    ["a greeting that accidentally matches one word", "how are you today"],
    // `doing` and `today` land in different paragraphs of about.md.
    ["scattered one-word matches", "how are we doing today?"],
  ])("%s gets a reaction, not an answer", async (_name, question) => {
    const answer = await answerFromDocs(question);
    expect(answer.kind).toBe("react");
    expect(answer.text).toBe("");
    expect(answer.source).toBe("");
  });

  test("a question whose words share one passage still answers", async () => {
    const answer = await answerFromDocs("how do I upload a video?");
    expect(answer.kind).toBe("answer");
    expect(answer.source).toBe(`${docsUrl()}/messages#images-and-videos`);
  });

  test("admits when the docs do not cover a question", async () => {
    const answer = await answerFromDocs("can zzzz frobnicate?");
    expect(answer.kind).toBe("unknown");
    expect(answer.text).toContain("could not find that in the docs");
    // The client only linkifies absolute urls, and swallows trailing punctuation into the href.
    expect(answer.text).toContain(` ${docsUrl()} `);
    expect(answer.source).toBe("");
  });

  test("a follow-up keeps the topic of the questions before it", async () => {
    const conversation = "Person: how do I make a channel private?\nHelp: Make it invite-only.\n\nPerson: and on my phone?";
    const answer = await answerFromDocs("how do I add my phone?", { conversation });
    expect(answer.kind).toBe("answer");
    expect(answer.source).toContain("/docs/");
  });
});

test("the server keeps no help answer cache or usage ledger", () => {
  const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
  expect(tables).not.toContain("help_answer_cache");
  expect(tables).not.toContain("help_usage");
});

test("help answers drop relative links and em dashes but keep absolute links", () => {
  const raw = "Pairing isn't available yet — view agents at [Open Agents](/?screen=agents). See [the guide](https://docs.slirc.org/agents).";
  expect(plainRelativeLinks(raw)).toBe("Pairing isn't available yet, view agents at Open Agents. See [the guide](https://docs.slirc.org/agents).");
});

// The beta help DM where the bot said "I could not find that in the docs" to questions the docs cover.
describe("retrieval for real questions", () => {
  const sections = (question: string) => searchDocs(question, corpus(), 6).map((hit) => `${hit.doc} > ${hit.section || ""}`);
  // What an answer is built from: the matched sections, best first.
  const context = (question: string) => searchDocs(question, corpus(), 6).map((hit) => `## ${hit.title} › ${hit.section || ""}\n${hit.text}`).join("\n\n");

  test("what Slirc is", () => {
    expect(sections("what even is slirc")[0]).toBe("home > What is Slirc?");
    // The first passages come from the overview itself, not another guide that happens to say Slirc.
    expect(searchDocs("what even is slirc", corpus(), 6).slice(0, 2).every((hit) => hit.doc === "home")).toBe(true);
  });

  test("what it drops from Slack", () => {
    expect(sections("what is the extra weight from slack?")[0]).toBe("about > ");
    expect(context("what is the extra weight from slack?")).toContain("lose the weight");
  });

  test("private channels are the invite-only section", () => {
    const found = sections("okay - how can I start channels that are private?");
    expect(found.slice(0, 2)).toEqual(["channels > Invite-only channels", "channels > Creating a channel"]);
    const text = context("okay - how can I start channels that are private?");
    expect(text).toContain("## Channels & invites › Invite-only channels");
    expect(text).toContain("Verified members can create an invite-only channel");
    expect(text).toContain("It defaults to invite-only.");
  });

  test("people in the DM list", () => {
    expect(sections("I see people in my direct messages list - who are they?").slice(0, 2)).toEqual(["channels > Direct messages", "channels > Direct messages"]);
    const text = context("I see people in my direct messages list - who are they?");
    expect(text).toContain("## Channels & invites › Direct messages");
    expect(text).toContain("Other people appear through membership in a public or workspace channel");
  });
});
