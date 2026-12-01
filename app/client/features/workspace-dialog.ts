import { workspaceRows } from "@client/workspace-mark.ts";
import { readWorkspaceOrder, savedWorkspaces, workspaceLink, writeWorkspaceOrder } from "@client/workspace-list.ts";
import { orderWorkspaces } from "@client/workspace-order.ts";
import { canSwitchWorkspace, exposeWorkspaceDialog, openWorkspace, saveShellWorkspaceOrder, shellOrdersWorkspaces, shellWorkspaces, watchShellWorkspaces, watchWorkspaceUnread } from "@client/native-shell.ts";
import type { ClientState } from "@client/client-state.ts";

export interface WorkspaceDialogDeps {
  ui: Pick<ClientState, "authenticated" | "workspace" | "workspaceBusy" | "workspaceChoices" | "workspaceDialog" | "workspaceUnread"> & { openWorkspaces: () => void };
  signal: AbortSignal;
}

export function createWorkspaceDialog(deps: WorkspaceDialogDeps) {
  const { ui, signal } = deps;

  // The rail and the dialog list the same rows: this workspace and the saved ones, in the order the
  // rail was given (workspace-order.ts). A browser keeps its own list; the Mac and iOS apps hand
  // theirs over. A Mac build that keeps the order hands its list over in that order already.
  const arrange = (saved: string[]) => orderWorkspaces(workspaceRows(location.origin, saved, ui.workspace), shellOrdersWorkspaces() ? saved : readWorkspaceOrder());
  function refreshWorkspaceChoices(): void {
    ui.workspaceChoices = arrange([]);
    if (!canSwitchWorkspace()) { ui.workspaceChoices = arrange(savedWorkspaces()); return; }
    void shellWorkspaces().then((saved) => { if (saved.length) ui.workspaceChoices = arrange(saved); });
  }

  // A drag on the rail ends here: the Mac app keeps the order for every page, anything else here.
  function saveWorkspaceOrder(origins: readonly string[]): void {
    if (!saveShellWorkspaceOrder(origins)) writeWorkspaceOrder(origins);
  }

  // A row in the workspace dialog. The app, or the browser, replaces this page with the workspace.
  function pickWorkspace(origin: string): void {
    if (origin === location.origin) { ui.workspaceDialog = false; return; }
    ui.workspaceBusy = true;
    const link = canSwitchWorkspace() ? undefined : workspaceLink(origin);
    void openWorkspace(origin, undefined, link).catch(() => {}).finally(() => { ui.workspaceBusy = false; ui.workspaceDialog = false; });
  }

  // Switch Workspace in the Mac app's menu opens the dialog while signed in, and its own picker otherwise.
  const hideWorkspaceDialog = exposeWorkspaceDialog(ui);

  signal.addEventListener("abort", hideWorkspaceDialog, { once: true });

  // The Mac app reports each workspace's unread count; the rail shows busy ones in full.
  const stopUnread = watchWorkspaceUnread((counts) => { ui.workspaceUnread = counts; });
  signal.addEventListener("abort", stopUnread, { once: true });

  // The Mac app refreshes the list on every page after a reorder or a switch.
  const stopShellList = watchShellWorkspaces(refreshWorkspaceChoices);
  signal.addEventListener("abort", stopShellList, { once: true });

  return { refreshWorkspaceChoices, pickWorkspace, saveWorkspaceOrder };
}
