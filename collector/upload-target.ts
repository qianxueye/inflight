/** Why uploads may not go to `server`, or null when they may: this Mac always, a tailnet name only with the upload secret. */
export function uploadRefusal(server: string, secret: string | undefined, own: string[]): string | null {
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    return `INFLIGHT_SERVER is not a URL: ${server}`;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return `INFLIGHT_SERVER must be http or https, not ${server}`;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || own.includes(host)) return null;
  if (!secret) return `INFLIGHT_SERVER must be on this Mac unless INFLIGHT_UPLOAD_SECRET is set, not ${server}`;
  const suffix = process.env.INFLIGHT_TAILNET_SUFFIX?.trim().toLowerCase().replace(/^\./, "");
  if (!suffix) return "INFLIGHT_TAILNET_SUFFIX must be set for uploads to another host";
  if (host.endsWith(`.${suffix}`) && host.length > suffix.length + 1) return null;
  return `INFLIGHT_SERVER must be on this Mac or a name under ${suffix}, not ${server}`;
}
