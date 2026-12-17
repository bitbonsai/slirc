import { workspaceRows } from "@client/workspace-mark.ts";
import { readWorkspaceOrder, savedWorkspaces, workspaceLink, writeWorkspaceOrder } from "@client/workspace-list.ts";
import { orderWorkspaces } from "@client/workspace-order.ts";
import { canSwitchWorkspace, exposeWorkspaceDialog, openWorkspace, saveShellWorkspaceOrder, shellOrdersWorkspaces, shellWorkspaces, watchShellWorkspaces, watchWorkspaceUnread } from "@client/native-shell.ts";
import type { ClientState } from "@client/client-state.ts";

export interface WorkspaceDialogDeps {
  ui: Pick<ClientState, "authenticated" | "workspace" | "workspaceBusy" | "workspaceChoices" | "workspaceDialog" | "workspaceUnread"> & { openWorkspaces: () => void };
  signal: AbortSignal;
  onUnreadChange?: () => void;
}

export function createWorkspaceDialog(deps: WorkspaceDialogDeps) {
  const { ui, signal } = deps;

  const arrange = (saved: string[]) => orderWorkspaces(workspaceRows(location.origin, saved, ui.workspace), shellOrdersWorkspaces() ? saved : readWorkspaceOrder());
  function refreshWorkspaceChoices(): void {
    ui.workspaceChoices = arrange([]);
    if (!canSwitchWorkspace()) { ui.workspaceChoices = arrange(savedWorkspaces()); return; }
    void shellWorkspaces().then((saved) => { if (saved.length) ui.workspaceChoices = arrange(saved); });
  }

  function saveWorkspaceOrder(origins: readonly string[]): void {
    if (!saveShellWorkspaceOrder(origins)) writeWorkspaceOrder(origins);
  }

  function pickWorkspace(origin: string): void {
    if (origin === location.origin) { ui.workspaceDialog = false; return; }
    ui.workspaceBusy = true;
    const link = canSwitchWorkspace() ? undefined : workspaceLink(origin);
    void openWorkspace(origin, undefined, link).catch(() => {}).finally(() => { ui.workspaceBusy = false; ui.workspaceDialog = false; });
  }

  const hideWorkspaceDialog = exposeWorkspaceDialog(ui);

  signal.addEventListener("abort", hideWorkspaceDialog, { once: true });

  const stopUnread = watchWorkspaceUnread((counts) => { ui.workspaceUnread = counts; deps.onUnreadChange?.(); });
  signal.addEventListener("abort", stopUnread, { once: true });

  const stopShellList = watchShellWorkspaces(refreshWorkspaceChoices);
  signal.addEventListener("abort", stopShellList, { once: true });

  return { refreshWorkspaceChoices, pickWorkspace, saveWorkspaceOrder };
}
