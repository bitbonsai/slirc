export const CONNECTING_DIM_DELAY_MS = 300;

export function createConnectingDim(apply: (on: boolean) => void, delayMs = CONNECTING_DIM_DELAY_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let on = false;

  return {
    set(connecting: boolean): void {
      if (connecting) {
        if (on || timer !== null) return;
        timer = setTimeout(() => { timer = null; on = true; apply(true); }, delayMs);
        return;
      }
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (on) { on = false; apply(false); }
    },
  };
}
