// The phone layout (tab bar, stacked screens) serves touch screens and any window up to 640px wide.
// The CSS layout blocks use the same query, so markup and styles switch together on resize.
export const PHONE_LAYOUT = "(pointer: coarse), (max-width: 640px)";

// The dev server sets `slirc_phone=1` for ?phone=1 to force the phone layout at any width.
export function phoneLayout(): boolean {
  return document.cookie.includes("slirc_phone=1") || matchMedia(PHONE_LAYOUT).matches;
}

export function watchLayout(onChange: (desktop: boolean) => void, signal: AbortSignal): void {
  matchMedia(PHONE_LAYOUT).addEventListener("change", () => onChange(!phoneLayout()), { signal });
}
