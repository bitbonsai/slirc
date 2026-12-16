export function testflightUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  const ok = url.protocol === "https:" && url.hostname === "testflight.apple.com" && !url.port
    && !url.username && !url.password && !url.search && !url.hash && /^\/join\/[A-Za-z0-9]+$/.test(url.pathname);
  return ok ? url.href : null;
}
