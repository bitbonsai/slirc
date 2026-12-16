import { type ClientState } from "@client/client-state.ts";
import { validSignInEmail } from "@client/pairing.ts";
import { routeFromMount, signInNext } from "@client/presentation.ts";

const safeNext = (next: unknown): string =>
  typeof next === "string" && next.length <= 200 && /^\/[a-zA-Z0-9._/-]*$/.test(next) && !next.startsWith("//") ? next : "/";

export function createSignIn(reactive: <T extends object>(value: T) => T, core: Pick<ClientState, "error">, navigate: (next: string) => void = (next) => location.assign(next)) {
  const local = reactive({
    email: "",

    emailOpen: false,

    name: "",
    linkBusy: false,
    linkSent: false,
    devLink: "",
    code: "",
    codeBusy: false,
    codeError: "",
  });

  let codeNext = "/";
  async function requestLink(): Promise<void> {
    if (local.linkBusy) return;
    local.linkBusy = true;
    core.error = "";
    local.linkSent = false;
    local.code = "";
    local.codeError = "";
    const email = String(local.email || "").trim();
    if (!validSignInEmail(email)) {
      core.error = "Enter a valid email.";
      local.linkBusy = false;
      return;
    }
    try {

      // /auth/verify redirects the signed-in tab back here.
      const currentRoute = routeFromMount(location.pathname, location.hash, location.search);
      codeNext = signInNext(currentRoute, location.origin);
      const response = await fetch("/auth/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name: String(local.name || "").trim().slice(0, 80), next: codeNext }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Request failed (${response.status})`);
      }
      const body = (await response.json().catch(() => ({}))) as { devLink?: unknown };
      local.devLink = typeof body.devLink === "string" ? body.devLink : "";
      local.linkSent = true;
    } catch (error) {
      core.error = error instanceof Error ? error.message : "Could not send the link.";
    } finally {
      local.linkBusy = false;
    }
  }

  function codeInput(): void {
    local.code = String(local.code || "").replace(/\D/g, "").slice(0, 6);
    local.codeError = "";
    if (local.code.length === 6) void submitCode();
  }
  async function submitCode(): Promise<void> {
    if (local.codeBusy) return;
    const code = String(local.code || "").replace(/\D/g, "");
    if (code.length !== 6) {
      local.codeError = "Enter the 6-digit code.";
      return;
    }
    local.codeBusy = true;
    local.codeError = "";
    try {
      const response = await fetch("/auth/code", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Slirc-Sign-In": "1" },
        body: JSON.stringify({ email: String(local.email || "").trim(), code, next: codeNext }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string; next?: unknown };
      if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);

      navigate(safeNext(body.next));
    } catch (error) {
      local.code = "";
      local.codeError = error instanceof Error ? error.message : "Could not check the code.";
      local.codeBusy = false;
    }
  }
  function reset(): void {
    local.linkSent = false;
    local.devLink = "";
    local.code = "";
    local.codeError = "";
    core.error = "";
  }

  function restored(): void { local.codeBusy = false; }
  return Object.assign(local, { requestLink, codeInput, submitCode, reset, restored });
}
