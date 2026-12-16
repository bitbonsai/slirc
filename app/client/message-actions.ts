import { type Message } from "@client/model.ts";
import { DEFAULT_REACTIONS, nextMessageIndex } from "@client/presentation.ts";
import { reactionSearchRows, type CustomEmoji, type EmojiSuggestion } from "@client/emoji.ts";
import { anchorPopupStyle, placePopup, popupAnchorName, popupInlineSide, popupMaxHeight, popupSide, supportsAnchorPositioning, visualViewportRect, type OpenPopup, type PopupTrigger } from "@client/popups.ts";
import { hideActiveTooltip } from "@client/tooltips.ts";
import { type ClientState } from "@client/client-state.ts";

export const REMIND_PRESETS = [
  { label: "In 20 minutes", when: "in 20m" },
  { label: "In 1 hour", when: "in 1h" },
  { label: "Tomorrow at 9:00", when: "tomorrow 9:00" },
] as const;

export function reminderQuote(text: string): string {
  const line = text.replace(/\s+/g, " ").replace(/["“”]/g, "'").trim();
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

export function reminderAbout(text: string, link: string): string {
  const quote = reminderQuote(text);
  return quote ? `"${quote}" ${link}` : link;
}

export function localDateTimeValue(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function nextFullHour(now: number): number {
  const date = new Date(now);
  date.setHours(date.getHours() + 1, 0, 0, 0);
  return date.getTime();
}

const MENU_HEIGHT = 220;

const REMIND_MAX_MS = 365 * 86_400_000;

export const REACTION_GRID_COLUMNS = 8;

export function createMessageActions(reactive: <T extends object>(value: T) => T, { core, nextTick, openPopup, canEdit, canDelete, startEdit, quoteMessage, openThreadForMessage, chooseReaction, focusComposer, deleteMessage, focusAfterDelete, messageLink, setReminder, customEmoji = () => [] }: {
  core: Pick<ClientState, 'messages' | 'isDesktop'>;
  openPopup: OpenPopup;
  nextTick: (callback?: () => void) => Promise<void>;
  canEdit: (message: Message) => boolean;
  canDelete: (message: Message) => boolean;
  startEdit: (message: Message) => void;
  quoteMessage: (message: Message) => void;
  openThreadForMessage: (message: Message) => Promise<void>;
  chooseReaction: (message: Message, emoji: string) => void;
  focusComposer: () => void;
  deleteMessage: (message: Message | undefined) => Promise<void>;
  focusAfterDelete: () => void;
  messageLink: (message: Message) => string;

  setReminder: (text: string, fireAt?: number) => Promise<void>;
  customEmoji?: () => CustomEmoji[];
}) {
  let pressTimer: number | null = null;
  let pressPoint: { x: number; y: number } | null = null;
  const local = reactive({
    actionMessageId: "",
    panelMenu: false,
    menuPoint: null as { x: number; y: number } | null,
    openReactionId: "",
    viewportRevision: 0,
    reactionQuery: "",
    reactionSearch: false,
    reactionIndex: 0,
    stampedReaction: "",
    pressFired: false,
    deleteCandidate: "",
    remindOpen: false,
    remindForm: false,
    remindValue: "",
    remindMin: "",
    remindMax: "",
    remindError: "",
  });
  let stampTimer: ReturnType<typeof setTimeout> | null = null;
  let reactionTrigger: HTMLElement | null = null;
  let panelMenuTrigger: HTMLElement | null = null;
  function viewportChanged(): void { local.viewportRevision += 1; }
  function stamp(value: string): void {
    if (stampTimer !== null) clearTimeout(stampTimer);
    local.stampedReaction = value;
    stampTimer = setTimeout(() => { local.stampedReaction = ""; stampTimer = null; }, 400);
  }
  async function confirmDelete(): Promise<void> {
    const message = core.messages.find((item: Message) => item.id === local.deleteCandidate);
    local.deleteCandidate = "";
    document.querySelector<HTMLDialogElement>("#delete-dialog")?.close();
    focusAfterDelete();
    await deleteMessage(message);
  }
  function reset(): void {
    closeActions(); pressCancel();
    if (stampTimer !== null) clearTimeout(stampTimer);
    stampTimer = null; local.stampedReaction = ""; local.pressFired = false;
    local.deleteCandidate = "";
    document.querySelector<HTMLDialogElement>("#delete-dialog")?.close();
  }
  function closeActions(): void {
    pressCancel();
    local.actionMessageId = "";
    local.panelMenu = false;
    panelMenuTrigger = null;
    local.menuPoint = null;
    local.openReactionId = "";
    reactionTrigger = null;
    local.reactionQuery = ""; local.reactionSearch = false;
    local.remindOpen = false; local.remindForm = false;
  }

  function toggleThreadMenu(message: Message): void {
    openPopup(closeActions);
    const opening = local.actionMessageId !== message.id;
    local.actionMessageId = opening ? message.id : "";
    local.menuPoint = null;
    local.openReactionId = "";
    reactionTrigger = null;
    local.pressFired = false;
    local.remindOpen = false; local.remindForm = false;
    if (opening) void nextTick(() => viewportChanged());
  }

  function toggleMenuAt(message: Message, trigger?: HTMLElement | null): void {
    const sameTrigger = !trigger || !panelMenuTrigger || trigger === panelMenuTrigger;
    const closing = local.panelMenu && local.actionMessageId === message.id && sameTrigger;
    if (closing) {
      closeMessageMenu(false);
      return;
    }
    openPopup(closeActions);
    local.actionMessageId = message.id;
    local.panelMenu = true;
    panelMenuTrigger = trigger ?? null;
    local.menuPoint = null;
    local.openReactionId = "";
    reactionTrigger = null;
    local.pressFired = false;
    local.remindOpen = false; local.remindForm = false;
    hideActiveTooltip();
    void nextTick(() => viewportChanged());
  }

  function panelMenuAnchor(): HTMLElement | null {
    return panelMenuTrigger && panelMenuTrigger.isConnected ? panelMenuTrigger : null;
  }

  function toggleReactionPicker(message: Message, trigger?: HTMLElement | null): void {
    if (!core.isDesktop) {
      toggleThreadMenu(message);
      return;
    }
    const id = message.id;
    const sameTrigger = !trigger || !reactionTrigger || trigger === reactionTrigger;
    const opening = local.openReactionId !== id || !sameTrigger;
    if (opening) openPopup(closeActions);
    local.openReactionId = opening ? id : "";
    reactionTrigger = opening ? (trigger ?? null) : null;
    local.actionMessageId = "";
    local.reactionQuery = ""; local.reactionSearch = false;

    if (opening) {
      hideActiveTooltip();
      void nextTick(() => viewportChanged());
    }
  }

  function pickEmoji(emoji: string): void {
    const message = core.messages.find((item: Message) => item.id === local.openReactionId);
    if (message) chooseReaction(message, emoji);
  }

  function closeReactionPicker(): void {
    local.openReactionId = "";
    reactionTrigger = null;
    local.reactionQuery = ""; local.reactionSearch = false;
  }

  function openReactionSearch(): void {
    local.reactionQuery = ""; local.reactionIndex = 0; local.reactionSearch = true;
    hideActiveTooltip();
    swapMenu(".reaction-search-input");
  }

  function closeReactionSearch(): void {
    local.reactionQuery = ""; local.reactionSearch = false;
    swapMenu(".reaction-search-open");
  }

  function reactionRows(): EmojiSuggestion[] {
    return reactionSearchRows(local.reactionQuery, customEmoji(), DEFAULT_REACTIONS);
  }

  function reactionQueryChanged(): void { local.reactionIndex = 0; }

  function reactWith(row: EmojiSuggestion | undefined): void {
    if (!row) return;
    if (local.openReactionId) pickEmoji(row.emoji);
    else fromSheet((message) => chooseReaction(message, row.emoji));
  }

  function reactionSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const rows = reactionRows();
    const stop = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.key === "Escape") { stop(); closeReactionSearch(); return; }
    if (event.key === "Enter") { stop(); reactWith(rows[local.reactionIndex]); return; }
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: REACTION_GRID_COLUMNS, ArrowUp: -REACTION_GRID_COLUMNS }[event.key];
    if (!step || !rows.length) return;

    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && local.reactionQuery) return;
    stop();
    local.reactionIndex = Math.min(rows.length - 1, Math.max(0, local.reactionIndex + step));
    void nextTick(() => document.querySelector(".reaction-search-grid [aria-selected=\"true\"]")?.scrollIntoView({ block: "nearest" }));
  }

  function popupAnchorStyles(id: string, role: "more" | "add"): string {
    return supportsAnchorPositioning() ? `anchor-name: ${popupAnchorName(`${id}-${role}`)}` : "";
  }

  function triggerBox(id: string, role: "more" | "add"): PopupTrigger | null {
    if (role === "add" && reactionTrigger && reactionTrigger.isConnected && reactionTrigger.getClientRects().length) {
      const r = reactionTrigger.getBoundingClientRect();
      return { top: r.top, left: r.left, right: r.right, bottom: r.bottom };
    }
    const row = [...document.querySelectorAll<HTMLElement>(".msg[data-message-id]")].find((el) => el.dataset.messageId === id);
    if (!row) return null;
    const trigger = row.querySelector<HTMLElement>(`.message-${role}`);
    const r = (trigger?.getClientRects().length ? trigger : row).getBoundingClientRect();
    return { top: r.top, left: r.left, right: r.right, bottom: r.bottom };
  }

  function activeMenu(id: string): HTMLElement | null {
    const row = [...document.querySelectorAll<HTMLElement>(".msg[data-message-id]")].find((el) => el.dataset.messageId === id);
    return row?.querySelector<HTMLElement>(".message-menu") ?? null;
  }

  function pickerStyle(): string {
    local.viewportRevision;
    if (!local.openReactionId) return "display: none";
    const box = triggerBox(local.openReactionId, "add");
    const picker = document.querySelector<HTMLElement>(".reaction-picker");
    if (!box || !picker) return "display: none";
    const size = { width: Math.max(picker.offsetWidth, 340), height: Math.max(picker.offsetHeight, 44) };
    const viewport = visualViewportRect();
    const useAnchor = supportsAnchorPositioning() && (!reactionTrigger || (reactionTrigger.classList.contains("message-add") && !reactionTrigger.closest("#reply-thread-panel")));
    if (useAnchor) {
      const side = popupSide(box, size, viewport);
      const maxHeight = popupMaxHeight(box, size, viewport, side);
      const cap = maxHeight ? `max-height: ${maxHeight}px; overflow-y: auto;` : "";
      return `${anchorPopupStyle(popupAnchorName(`${local.openReactionId}-add`), side, popupInlineSide(box, size, viewport))} ${cap}`;
    }
    const place = placePopup(box, size, viewport);
    const cap = place.maxHeight ? `max-height: ${place.maxHeight}px; overflow-y: auto;` : "";
    return `top: ${place.top}px; left: ${place.left}px; bottom: auto; right: auto; ${cap}`;
  }

  function menuStyle(): string {
    local.viewportRevision;
    if (!local.actionMessageId) return "display: none";
    const menu = activeMenu(local.actionMessageId) ?? document.querySelector<HTMLElement>(".message-menu");
    if (!menu) return "display: none";

    const size = { width: Math.max(menu.offsetWidth, 160), height: menu.offsetHeight || MENU_HEIGHT };
    const viewport = visualViewportRect();
    if (local.menuPoint) {
      const box: PopupTrigger = { top: local.menuPoint.y, bottom: local.menuPoint.y, left: local.menuPoint.x, right: local.menuPoint.x };
      const place = placePopup(box, size, viewport);
      const cap = place.maxHeight ? `max-height: ${place.maxHeight}px; overflow-y: auto;` : "";
      return `position: fixed; top: ${place.top}px; left: ${place.left}px; bottom: auto; right: auto; ${cap}`;
    }
    const box = triggerBox(local.actionMessageId, "more");
    if (!box) return "display: none";
    if (supportsAnchorPositioning()) {
      const side = popupSide(box, size, viewport);
      const maxHeight = popupMaxHeight(box, size, viewport, side);
      const cap = maxHeight ? `max-height: ${maxHeight}px; overflow-y: auto;` : "";
      return `${anchorPopupStyle(popupAnchorName(`${local.actionMessageId}-more`), side, popupInlineSide(box, size, viewport))} ${cap}`;
    }
    const place = placePopup(box, size, viewport);
    const cap = place.maxHeight ? `max-height: ${place.maxHeight}px; overflow-y: auto;` : "";
    return `position: fixed; top: ${place.top}px; left: ${place.left}px; bottom: auto; right: auto; ${cap}`;
  }

  function isInteractiveTarget(target: EventTarget | null): boolean {
    if (typeof Element === "undefined" || !(target instanceof Element)) return false;
    if (target.closest(".message-menu")) return true;
    if (target.closest("input, textarea, select, a, [contenteditable=''], [contenteditable='true']")) return true;
    const button = target.closest("button");
    return !!button && !button.classList.contains("message-more") && !button.classList.contains("message-add") && !button.classList.contains("reaction-add");
  }

  function messageKeydown(event: KeyboardEvent, message: Message): void {
    if (isInteractiveTarget(event.target)) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (local.actionMessageId === message.id) closeMessageMenu(true);
      else focusComposer();
      return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const rows = [...document.querySelectorAll<HTMLElement>(".msg[data-message-id]")];
      const index = rows.findIndex((row) => row.dataset.messageId === message.id);
      const target = nextMessageIndex(index, rows.length, event.key);
      if (target === "stay") return;
      if (target === "composer") { focusComposer(); return; }
      const next = rows[target]!;
      next.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      next.classList.add("kb-focus");
      next.addEventListener("blur", () => next.classList.remove("kb-focus"), { once: true });
      next.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key.toLowerCase() === "e") {
      if (canEdit(message)) { event.preventDefault(); startEdit(message); }
      return;
    }
    if (event.key.toLowerCase() === "d") {
      if (canDelete(message)) { event.preventDefault(); requestDelete(message); }
      return;
    }
    if (event.key.toLowerCase() === "q") {
      event.preventDefault();
      quoteMessage(message);
      return;
    }
    if (event.key.toLowerCase() === "t") { event.preventDefault(); void openThreadForMessage(message); return; }
    if (event.key.toLowerCase() === "r") { event.preventDefault(); toggleReactionPicker(message); }
  }

  function pressStart(event: TouchEvent, message: Message, onPress?: () => void): void {
    if (event.touches.length !== 1) return;
    openPopup(closeActions);
    pressCancel();
    const touch = event.touches[0]!;
    pressPoint = { x: touch.clientX, y: touch.clientY };
    local.pressFired = false;
    pressTimer = globalThis.setTimeout(() => {
      pressTimer = null;
      openPopup(closeActions);
      local.pressFired = true;
      navigator.vibrate?.(10);
      getSelection()?.removeAllRanges();
      if (onPress) { onPress(); return; }
      local.actionMessageId = message.id;
      local.openReactionId = "";
      local.reactionQuery = ""; local.reactionSearch = false;
      local.remindOpen = false; local.remindForm = false;
    }, 420) as unknown as number;
  }

  function pressMove(event: TouchEvent): void {
    if (pressTimer === null || !pressPoint || event.touches.length !== 1) return;
    const touch = event.touches[0]!;

    if (Math.abs(touch.clientX - pressPoint.x) > 12 || Math.abs(touch.clientY - pressPoint.y) > 12) pressCancel();
  }

  function pressEnd(event?: TouchEvent): void {

    if (local.pressFired) event?.preventDefault();
    pressCancel();
  }

  function pressContextMenu(event: MouseEvent | Event, message?: Message, inPanel = false): void {
    if (pressTimer !== null || local.pressFired) { event.preventDefault(); return; }
    if (globalThis.matchMedia?.("(pointer: coarse)").matches || !message || message.state !== "confirmed" || !message.serverId) return;
    if (typeof window !== "undefined" && window.getSelection?.()?.toString()) return;
    if (isInteractiveTarget(event.target)) return;
    event.preventDefault();
    const mouse = event as MouseEvent;
    openPopup(closeActions);
    local.actionMessageId = message.id;
    local.panelMenu = inPanel;
    panelMenuTrigger = null;
    local.menuPoint = typeof mouse.clientX === "number" && typeof mouse.clientY === "number"
      ? { x: mouse.clientX, y: mouse.clientY }
      : null;
    local.openReactionId = "";
    local.pressFired = false;
    local.remindOpen = false; local.remindForm = false;
    hideActiveTooltip();
  }

  function pressCancel(): void {
    if (pressTimer !== null) { clearTimeout(pressTimer); pressTimer = null; }
    pressPoint = null;
  }

  function closeMessageMenu(focusTrigger = false): void {
    const rowId = local.actionMessageId;
    const panelTrigger = panelMenuTrigger;
    local.actionMessageId = "";
    local.panelMenu = false;
    panelMenuTrigger = null;
    local.menuPoint = null;
    local.openReactionId = "";
    reactionTrigger = null;
    local.reactionQuery = ""; local.reactionSearch = false;
    local.remindOpen = false; local.remindForm = false;
    if (!focusTrigger || !rowId) return;
    if (panelTrigger?.isConnected) { panelTrigger.focus(); return; }
    const row = [...document.querySelectorAll<HTMLElement>(".msg[data-message-id]")].find((el) => el.dataset.messageId === rowId);
    row?.querySelector<HTMLElement>(".message-more")?.focus();
  }

  function actionMessage(): Message | undefined {
    return local.actionMessageId ? core.messages.find((item: Message) => item.id === local.actionMessageId) : undefined;
  }

  function fromSheet(run: (message: Message) => unknown): void {
    const message = actionMessage();
    document.querySelector<HTMLDialogElement>("#message-sheet")?.close();
    closeMessageMenu(false);
    if (message) void run(message);
  }

  function swapMenu(focusSelector: string): void {
    void nextTick(() => {
      viewportChanged();
      void nextTick(() => [...document.querySelectorAll<HTMLElement>(focusSelector)].find((item) => item.getClientRects().length > 0)?.focus());
    });
  }

  function openRemind(): void {
    local.remindOpen = true;
    swapMenu(".remind-presets button");
  }

  function closeRemind(): Message | undefined {
    const message = actionMessage();
    const sheet = document.querySelector<HTMLDialogElement>("#message-sheet");
    const onSheet = !!sheet?.open;
    sheet?.close();
    closeMessageMenu(!onSheet);
    return message;
  }

  async function remindAt(when: string): Promise<void> {
    const message = closeRemind();
    if (message) await setReminder(`${when} ${reminderAbout(message.text || "", messageLink(message))}`);
  }

  function openRemindForm(): void {
    const now = Date.now();
    local.remindValue = localDateTimeValue(nextFullHour(now));
    local.remindMin = localDateTimeValue(now);
    local.remindMax = localDateTimeValue(now + REMIND_MAX_MS);
    local.remindError = "";
    local.remindForm = true;
    swapMenu(".remind-form input");
  }

  function remindBack(): void {
    local.remindForm = false;
    openRemind();
  }

  async function remindCustom(): Promise<void> {
    const fireAt = new Date(local.remindValue).getTime();
    const now = Date.now();
    const error = !Number.isFinite(fireAt) || fireAt <= now ? "Pick a time in the future" : fireAt > now + REMIND_MAX_MS ? "Pick a time within a year" : "";
    if (error) { local.remindError = error; return; }
    const message = closeRemind();
    if (message) await setReminder(reminderAbout(message.text || "", messageLink(message)), fireAt);
  }

  function menuKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const menu = event.currentTarget as HTMLElement;
    const items = [...menu.querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.disabled && button.getClientRects().length > 0);
    if (!items.length) return;
    const stop = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.key === "Escape") { stop(); closeMessageMenu(true); return; }

    if ((event.target as HTMLElement | null)?.tagName === "INPUT") return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") { stop(); items[(current + 1) % items.length]!.focus(); return; }
    if (event.key === "ArrowUp") { stop(); items[(current - 1 + items.length) % items.length]!.focus(); return; }
    if (event.key === "Home") { stop(); items[0]!.focus(); return; }
    if (event.key === "End") { stop(); items[items.length - 1]!.focus(); return; }
  }

  function requestDelete(message: Message): void {
    if (!canDelete(message)) return;
    openPopup();
    local.deleteCandidate = message.id;
    closeMessageMenu(false);
    const dialog = document.querySelector<HTMLDialogElement>("#delete-dialog");
    void nextTick(() => { if (dialog && !dialog.open) dialog.showModal(); });
  }

  function cancelDelete(): void {
    const candidate = core.messages.find((item: Message) => item.id === local.deleteCandidate);
    local.deleteCandidate = "";
    document.querySelector<HTMLDialogElement>("#delete-dialog")?.close();
    if (candidate) {
      const row = [...document.querySelectorAll<HTMLElement>(".msg[data-message-id]")].find((el) => el.dataset.messageId === candidate.id);
      row?.querySelector<HTMLElement>(".message-more")?.focus();
    }
  }

  return Object.assign(local, {
    closeActions,
    toggleThreadMenu,
    toggleMenuAt,
    panelMenuAnchor,
    toggleReactionPicker,
    pickEmoji,
    closeReactionPicker,
    openReactionSearch,
    closeReactionSearch,
    reactionRows,
    reactionQueryChanged,
    reactWith,
    reactionSearchKeydown,
    popupAnchorStyles,
    pickerStyle,
    menuStyle,
    isInteractiveTarget,
    messageKeydown,
    pressStart,
    pressMove,
    pressEnd,
    pressCancel,
    pressContextMenu,
    closeMessageMenu,
    actionMessage,
    fromSheet,
    menuKeydown,
    requestDelete,
    cancelDelete,
    remindPresets: REMIND_PRESETS,
    openRemind,
    remindAt,
    openRemindForm,
    remindBack,
    remindCustom,
    confirmDelete, stamp, reset,
    init(): void {
      window.addEventListener("resize", viewportChanged);
      window.visualViewport?.addEventListener("resize", viewportChanged);
      window.visualViewport?.addEventListener("scroll", viewportChanged);
    },
    destroy(): void {
      reset();
      window.removeEventListener("resize", viewportChanged);
      window.visualViewport?.removeEventListener("resize", viewportChanged);
      window.visualViewport?.removeEventListener("scroll", viewportChanged);
    },
  });
}
