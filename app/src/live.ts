type Send = (event: string, data: unknown) => void;

const listeners = new Map<string, Set<Send>>();

export function subscribe(nick: string, send: Send) {
  const key = nick.toLowerCase();
  const set = listeners.get(key) ?? new Set<Send>();
  set.add(send);
  listeners.set(key, set);
  return () => {
    set.delete(send);
    if (!set.size) listeners.delete(key);
  };
}

export function publish(nick: string, event: string, data: unknown) {
  const set = listeners.get(nick.toLowerCase());
  if (!set) return;
  for (const send of [...set]) {
    try {
      send(event, data);
    } catch {}
  }
}

export function publishWhere(include: (nick: string) => boolean, event: string, data: unknown) {
  for (const nick of [...listeners.keys()]) if (include(nick)) publish(nick, event, data);
}

export function channelsChanged(channel: string, nicks: Iterable<string>, member: boolean, extra: { deleted?: true } = {}) {
  for (const nick of new Set([...nicks].map((nick) => nick.toLowerCase()))) publish(nick, "channels", { channel, member, ...extra });
}
