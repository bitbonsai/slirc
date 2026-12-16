import { type AccountScope } from "@client/model.ts";
import { type Composer } from "@client/drafts.ts";
import { type Outbox } from "@client/outbox.ts";
import { type RelayBridge } from "@client/protocol.ts";
import { type AuthorizedConversation, type SyncEngine } from "@client/sync.ts";
import { type ClientDatabase } from "@client/db.ts";
import { type ConversationProjection, type UnreadProjection } from "@client/store.ts";

export interface PendingDm { nick: string; accountId: string; state: "provisioning" | "failed"; error?: string }

export interface RuntimeState {
  db: ClientDatabase | null;
  outbox: Outbox | null;
  sync: SyncEngine | null;
  bridge: RelayBridge | null;
  composer: Composer | null;
  socket: WebSocket | null;
  scope: AccountScope | null;

  roomId: string | null;
  currentScope: string;

  authenticatedAccountId: string;

  stopped: boolean;

  suspended: boolean;
  signingOut: boolean;

  renderEpoch: number;

  pendingInitialRoute: string;

  projection: ConversationProjection | null;
  unreadProjection: UnreadProjection | null;

  connecting: Promise<void>;

  connectEpoch: number;

  navIntent: number;
  capsOk: boolean;
  authorized: AuthorizedConversation[];
  directories: Map<string, AuthorizedConversation>;
  pendingDms: Map<string, PendingDm>;
  composerTextByConversation: Map<string, string>;

  serverMarkers: Map<string, string>;
}

export function createRuntimeState(): RuntimeState {
  return {
    db: null,
    outbox: null,
    sync: null,
    bridge: null,
    composer: null,
    socket: null,
    scope: null,
    roomId: null,
    currentScope: "",
    authenticatedAccountId: "",
    stopped: false,
    suspended: false,
    signingOut: false,
    renderEpoch: 0,
    pendingInitialRoute: "",
    projection: null,
    unreadProjection: null,
    connecting: Promise.resolve(),
    connectEpoch: 0,
    navIntent: 0,
    capsOk: true,
    authorized: [],
    directories: new Map(),
    pendingDms: new Map(),
    composerTextByConversation: new Map(),
    serverMarkers: new Map(),
  };
}
