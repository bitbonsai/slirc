import { founderWelcomeText } from "../shared/founder-welcome.ts";

export type WelcomeJob = { id: string; recipientNick: string; state: "pending" | "claimed"; claimId: string | null };
export type WelcomeOperation = { state: string; serverId: string | null };
export type WelcomeOutcome = WelcomeOperation | "timeout";
export type WelcomeFeed = { enabled: boolean; jobs: WelcomeJob[] };

export interface FounderWelcomeDeps {
  jobs(): Promise<WelcomeFeed>;
  claim(jobId: string): Promise<string | null>;
  delivered(jobId: string, claimId: string, msgid: string | null): Promise<void>;
  release(jobId: string, claimId: string): Promise<void>;

  conversation(recipientNick: string): Promise<string | null>;
  readOperation(opId: string): Promise<WelcomeOperation | null>;
  enqueue(conversationId: string, opId: string, text: string): Promise<void>;

  waitOutcome(opId: string, timeoutMs: number): Promise<WelcomeOutcome>;
  drop(opId: string): Promise<void>;

  readClaim(jobId: string): string | null;
  rememberClaim(jobId: string, claimId: string): void;
  forgetClaim(jobId: string): void;

  alive?(): boolean;

  owner?: { nick?: string; name?: string };
}

export const WELCOME_OP_PREFIX = "fw-";
export function welcomeOperationId(jobId: string): string {
  return `${WELCOME_OP_PREFIX}${jobId}`;
}

export async function drainFounderWelcome(deps: FounderWelcomeDeps, log: (message: string) => void = () => {}): Promise<void> {
  const alive = () => deps.alive?.() ?? true;
  if (!alive()) return;
  let feed: WelcomeFeed;
  try {
    feed = await deps.jobs();
  } catch {
    return;
  }
  if (!alive()) return;
  for (const job of feed.jobs) {
    if (!alive()) return;
    const opId = welcomeOperationId(job.id);
    let existing: WelcomeOperation | null = null;
    try {
      existing = await deps.readOperation(opId);
    } catch {
      continue;
    }
    if (!alive()) return;

    if (existing?.state === "confirmed") {
      let claimId = job.claimId;
      if (!claimId) {
        try { claimId = await deps.claim(job.id); } catch { claimId = null; }
        if (claimId) deps.rememberClaim(job.id, claimId);
      }
      if (claimId && alive()) {
        try { await deps.delivered(job.id, claimId, existing.serverId); deps.forgetClaim(job.id); } catch { }
      }
      continue;
    }

    if (!feed.enabled) continue;

    if (existing?.state === "uncertain") continue;

    if (existing?.state === "failed") {
      try { await deps.drop(opId); } catch { continue; }
    }

    let claimId = job.claimId;
    if (job.state === "claimed" && !existing && (!claimId || deps.readClaim(job.id) !== claimId)) continue;
    if (!claimId) {
      try { claimId = await deps.claim(job.id); } catch { claimId = null; }
      if (!claimId) continue;
      deps.rememberClaim(job.id, claimId);
    }
    if (!alive()) return;
    if (!existing || existing.state === "failed") {
      const conversationId = await deps.conversation(job.recipientNick).catch(() => null);
      if (!alive()) return;
      if (!conversationId) {

        try { await deps.release(job.id, claimId); deps.forgetClaim(job.id); } catch { }
        continue;
      }
      try {
        await deps.enqueue(conversationId, opId, founderWelcomeText(deps.owner));
      } catch (error) {
        log(error instanceof Error ? error.message : "welcome enqueue failed");
        try { await deps.release(job.id, claimId); deps.forgetClaim(job.id); } catch { }
        continue;
      }
    }
    const outcome = await deps.waitOutcome(opId, 30_000);
    if (outcome === "timeout") continue;
    if (outcome.state === "confirmed") {
      try { await deps.delivered(job.id, claimId, outcome.serverId); deps.forgetClaim(job.id); } catch { }
    } else if (outcome.state === "failed") {
      try { await deps.drop(opId); } catch { }
      try { await deps.release(job.id, claimId); deps.forgetClaim(job.id); } catch { }
    }

  }
}

export interface FounderWelcomeUi {
  available: boolean;
  enabled: boolean;
  busy: boolean;
  note: string;
  pending: number;
}

export interface FounderWelcomeOptions {

  load(): Promise<{ enabled: boolean; pending: number } | null>;
  save(enabled: boolean): Promise<void>;
  drain(): Promise<void>;

  setInterval?(handler: () => void, ms: number): unknown;
  clearInterval?(handle: unknown): void;
  periodMs?: number;
}

export function createFounderWelcome(reactive: <T extends object>(value: T) => T, options: FounderWelcomeOptions) {
  const state = reactive<FounderWelcomeUi>({ available: false, enabled: false, busy: false, note: "", pending: 0 });
  const setIntervalFn = options.setInterval ?? ((handler: () => void, ms: number) => setInterval(handler, ms));
  const clearIntervalFn = options.clearInterval ?? ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>));
  const periodMs = options.periodMs ?? 60_000;
  let timer: unknown = null;

  function stopPeriodic(): void {
    if (timer === null) return;
    clearIntervalFn(timer);
    timer = null;
  }

  function startPeriodic(): void {
    if (timer !== null) return;
    timer = setIntervalFn(() => {
      if (state.available && state.enabled) void options.drain().catch(() => {});
    }, periodMs);
  }

  async function load(): Promise<void> {
    const settings = await options.load().catch(() => null);

    if (!settings) {
      state.available = false; state.pending = 0; state.note = ""; state.busy = false;
      stopPeriodic();
      return;
    }
    state.available = true;
    state.enabled = settings.enabled;
    state.pending = settings.pending;
    if (settings.enabled) {
      void options.drain().catch(() => {});
      startPeriodic();
    } else {
      stopPeriodic();
    }
  }

  function reset(): void {
    stopPeriodic();
    state.available = false; state.enabled = false; state.busy = false; state.note = ""; state.pending = 0;
  }

  async function setEnabled(enabled: boolean): Promise<void> {
    if (!state.available || state.busy) return;
    state.busy = true;
    state.note = "";
    try {
      await options.save(enabled);
      state.enabled = enabled;
      if (enabled) {
        state.note = "On. New members who verify now get your welcome.";
        void options.drain().catch(() => {});
        startPeriodic();
      } else {
        state.note = "Off. New members are not queued.";
        stopPeriodic();
      }
    } catch (error) {
      state.note = error instanceof Error ? error.message : "Could not save the setting.";
    } finally {
      state.busy = false;
    }
  }

  return { state, load, setEnabled, reset, periodicActive: () => timer !== null };
}
