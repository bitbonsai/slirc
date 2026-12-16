export const PHONE_LAYOUT = "(pointer: coarse), (max-width: 640px)";

export function phoneLayout(): boolean {
  return document.cookie.includes("slirc_phone=1") || matchMedia(PHONE_LAYOUT).matches;
}

export function watchLayout(onChange: (desktop: boolean) => void, signal: AbortSignal): void {
  matchMedia(PHONE_LAYOUT).addEventListener("change", () => onChange(!phoneLayout()), { signal });
}
