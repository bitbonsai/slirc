import type { HarnessInfo } from "../../../shared/harnesses.ts";

export type Env = Record<string, string | undefined>;

export type Step = { doing: string; apply(): void };

export type Detected = {
  installed: boolean;
  inside: boolean;
  version?: string;
};

export type AdapterStatus = {
  state: "missing" | "current" | "outdated" | "conflict";
  version?: string;
  detail?: string;
};

export type Launch = { bin: string; args: string[]; env: Env };

export type Harness = HarnessInfo & {

  localCommand?(env: Env, workspace: string): string;

  sessionKey?(env: Env): string | undefined;

  detect(env: Env): Detected;
  status(env: Env, version: string): AdapterStatus;

  install(env: Env, version: string): Step[];
  uninstall(env: Env): Step[];

  launch(host: string, env: Env, extra: string[]): Launch;
};
