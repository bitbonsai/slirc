export type HarnessInfo = {
  id: string;
  name: string;
  released: boolean;
  homepage: string;

  sessionCommand(workspace: string): string;

  perFolder?: boolean;

  terminalOnly?: boolean;

  reloadHint?: string;

  reloadStartsNewSession?: boolean;
};

const slashCommand = (workspace: string) => (workspace ? `/slirc ${workspace}` : "/slirc");

export const harnessInfo = {
  pi: {
    id: "pi",
    name: "Pi",
    released: true,
    homepage: "https://pi.dev",
    sessionCommand: slashCommand,
    reloadHint: "/reload",
  },
  claude: {
    id: "claude",
    name: "Claude Code",
    released: true,
    homepage: "https://claude.com/claude-code",
    sessionCommand: slashCommand,
    reloadHint: "/reload-plugins",
    perFolder: true,
  },
  codex: {
    id: "codex",
    name: "Codex",
    released: true,
    homepage: "https://developers.openai.com/codex/cli",

    terminalOnly: true,

    sessionCommand: (workspace: string) => (workspace ? `slirc ${workspace}` : "slirc"),

    reloadHint: "/new",
    reloadStartsNewSession: true,
  },

  opencode: {
    id: "opencode",
    name: "OpenCode",
    released: true,
    homepage: "https://opencode.ai",
    sessionCommand: slashCommand,
  },
} satisfies Record<string, HarnessInfo>;

export const harnessInfos: HarnessInfo[] = [harnessInfo.pi, harnessInfo.claude, harnessInfo.codex, harnessInfo.opencode];

const LEGACY_IDS: Record<string, string> = { "claude-code": "claude" };
export const canonicalHarness = (id: string) => LEGACY_IDS[id] ?? id;

export const releasedHarnessInfos = () => harnessInfos.filter((harness) => harness.released);
export const harnessInfoById = (id: string) => harnessInfos.find((harness) => harness.id === canonicalHarness(id));
