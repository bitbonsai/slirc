import { expect, test } from "bun:test";
import { directInviteEmail, inviteEmail, magicLinkEmail } from "../src/email.ts";

// The pre-launch wording belongs to the public playground; the private case is checked below.
process.env.SLIRC_MODE = "public_playground";

test("magic link email carries the link, logo, and escapes untrusted text", () => {
  const url = "https://app.slirc.org/auth/verify?token=abc&next=%2F";
  const email = magicLinkEmail({ url, nick: "<script>x</script>", verified: false, origin: "https://app.slirc.org" });
  expect(email.subject).toBe("Verify your Slirc email for app.slirc.org");
  expect(email.html).toContain('href="https://app.slirc.org/auth/verify?token=abc&amp;next=%2F"');
  expect(email.html).not.toContain("<script>");
  expect(email.text).toContain(url);
  expect(magicLinkEmail({ url, nick: "bitbonsai", verified: true, origin: "https://app.slirc.org" }).subject).toBe("Your Slirc sign-in code for app.slirc.org");
  expect(email.html).not.toContain("Your code");
});

test("invite email names the room, the inviter, and escapes both", () => {
  const email = inviteEmail({ url: "https://app.slirc.org/join/abc", channel: "#garden", inviter: "<b>bitbonsai</b>", origin: "https://app.slirc.org" });
  expect(email.subject).toContain("invited you to #garden");
  expect(email.html).toContain('href="https://app.slirc.org/join/abc"');
  expect(email.html).toContain("&lt;b&gt;bitbonsai&lt;/b&gt;");
  expect(email.html).not.toContain("<b>");
  expect(email.text).toContain("https://app.slirc.org/join/abc");
});

test("direct invite keeps the private-conversation framing, shares the layout, and escapes the inviter", () => {
  const email = directInviteEmail({ url: "https://app.slirc.org/join/abc", inviter: "<b>Ada</b>", origin: "https://app.slirc.org" });
  expect(email.subject).toBe("<b>Ada</b> invited you to chat on app.slirc.org");
  expect(email.html).toContain("&lt;b&gt;Ada&lt;/b&gt;");
  expect(email.html).not.toContain("<b>");
  expect(email.text).toContain("Expires in seven days.");
  expect(email.text).not.toContain("#");
});
