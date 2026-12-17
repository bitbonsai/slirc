type Item = { kind?: string; nick?: string; channel?: string; wireTarget?: string; conversationId?: string };
type Thread = { title: string; label: string; unread: number };
type Class = (string | false)[];

export type RowsScope = {
  direct: boolean;
  channel: string;
  isMuted(target: string): boolean;
  isStarred(id: string): boolean;
  conversationIdForDm(channel: string): string;
  avatarStatusLabel(nick: string): string;
  openDirect(nick: string): void;
  openRoom(target: string): void;
  unreadCount(id: string): number;
};

const roomActive = (s: RowsScope, target: string): boolean => !s.direct && s.channel === target;
const directActive = (s: RowsScope, nick: string): boolean => s.direct && s.channel === nick;
const dmId = (s: RowsScope, item: Item): string => s.conversationIdForDm(item.channel!);
const dmMuted = (s: RowsScope, item: Item): boolean => s.isMuted("dm:" + dmId(s, item));
const sectionUnread = (s: RowsScope, items: readonly Item[]): number =>
  items.reduce((sum, item) => {
    const id = item.conversationId || (item.channel ? dmId(s, item) : "");
    return sum + (id ? s.unreadCount(id) : 0);
  }, 0);

export function conversationRowsComponent() {
  return {

    openStarred(this: RowsScope, item: Item): void {
      if (item.kind === "dm") this.openDirect(item.nick!);
      else this.openRoom(item.wireTarget!);
    },

    dmId(this: RowsScope, item: Item): string {
      return dmId(this, item);
    },
    sectionUnread(this: RowsScope, items: readonly Item[]): number {
      return sectionUnread(this, items);
    },
    sectionBadge(this: RowsScope, items: readonly Item[]): string {
      const count = sectionUnread(this, items);
      return count > 99 ? "99+" : count ? String(count) : "";
    },
    rowTip(this: RowsScope, nick: string): string {
      return nick + " · " + this.avatarStatusLabel(nick);
    },

    starLabel(this: RowsScope, id: string, noun: string): string {
      return (this.isStarred(id) ? "Unstar " : "Star ") + noun;
    },
    threadLabel(thread: Thread): string {
      return "Open thread: " + thread.title + ", " + thread.label + (thread.unread ? ", " + thread.unread + " unread" : "");
    },

    starredClass(this: RowsScope, item: Item): Class {
      const dm = item.kind === "dm";
      const active = dm ? directActive(this, item.nick!) : roomActive(this, item.wireTarget!);
      return [active && "active", this.isMuted(dm ? "dm:" + item.conversationId : item.wireTarget!) && "muted-room"];
    },
    channelClass(this: RowsScope, item: Item): Class {
      return [roomActive(this, item.wireTarget!) && "active", this.isMuted(item.wireTarget!) && "muted-room"];
    },
    groupClass(this: RowsScope, item: Item): Class {
      return [roomActive(this, item.wireTarget!) && "active"];
    },
    dmClass(this: RowsScope, item: Item): Class {
      return [directActive(this, item.nick!) && "active", dmMuted(this, item) && "muted-room"];
    },

    starredPhoneClass(this: RowsScope, item: Item): string | false {
      return item.kind === "dm" && this.isMuted("dm:" + item.conversationId) && "muted-room";
    },
    dmPhoneClass(this: RowsScope, item: Item): string | false {
      return dmMuted(this, item) && "muted-room";
    },
  };
}
