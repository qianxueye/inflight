import { execFileSync } from "node:child_process";
import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const API = "https://api.github.com";
/** An App call that has not answered in this long has hung. Plain configuration. */
const REQUEST_TIMEOUT_MS = 30_000;
/** JWT issued this far in the past, against clock drift. Plain configuration. */
const JWT_BACKDATE_S = 60;
/** JWT lifetime from now; GitHub caps it at ten minutes. Plain configuration. */
const JWT_LIFETIME_S = 540;
/** An installation token is renewed this long before GitHub's expiry. Plain configuration. */
const RENEW_MARGIN_MS = 5 * 60_000;
/** A login without an installation re-lists installations at most this often. Plain configuration. */
const RELIST_EVERY_MS = 10 * 60_000;
/** Printable ASCII without space, what a bearer header can carry. Protocol rule. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

/** A failed response's body for an error message: an HTML error page (a proxy's 502) shrinks to its title. */
export function errorDetail(body: string, max: number): string {
  if (!/^\s*</.test(body)) return body.slice(0, max);
  const title = /<title>([^<]*)<\/title>/i.exec(body)?.[1]?.trim();
  return (title ?? "HTML error page").replace(/^\d{3}\s+/, "").slice(0, max);
}

/** `raw` trimmed; a value a header cannot carry throws naming `source`, never the value, which fetch would echo. */
export function headerToken(source: string, raw: string): string {
  const value = raw.trim();
  if (!HEADER_SAFE.test(value)) throw new Error(`${source} is empty or holds characters a request header cannot carry`);
  return value;
}

/** Tokens for GitHub requests, one per owner; the Mac's single token serves every owner. */
export interface Credentials {
  readonly app: boolean;
  token(owner: string): Promise<string>;
  /** Drops `stale` so the next token() for `owner` mints a new one; a no-op for the single token. */
  renew(owner: string, stale: string): void;
}

/** The gh CLI's own login, read once: one credential for every owner. */
function singleToken(): Credentials {
  let cached: string | null = null;
  return {
    app: false,
    token: async () =>
      (cached ??=
        process.env.GITHUB_TOKEN !== undefined
          ? headerToken("GITHUB_TOKEN", process.env.GITHUB_TOKEN)
          : headerToken("gh auth token", execFileSync("gh", ["auth", "token"], { encoding: "utf8" }))),
    renew: () => {},
  };
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

/** An RS256 App JWT, signed with the App's private key. */
export function appJwt(appId: string, key: KeyObject, nowS = Math.floor(Date.now() / 1000)): string {
  const head = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iat: nowS - JWT_BACKDATE_S, exp: nowS + JWT_LIFETIME_S, iss: appId }))}`;
  return `${head}.${b64url(sign("sha256", Buffer.from(head), key))}`;
}

function loadKey(path: string): KeyObject {
  let pem: string;
  try {
    pem = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`INFLIGHT_APP_KEY_FILE ${path} cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
  try {
    return createPrivateKey(pem);
  } catch {
    throw new Error(`INFLIGHT_APP_KEY_FILE ${path} is not a private key`);
  }
}

/** The GitHub App: one installation token per account login, compared without case. */
export function appCredentials(appId: string, keyFile: string, meter: (entry: Record<string, unknown>) => void): Credentials {
  const key = loadKey(keyFile);
  const appCall = async (path: string, method = "GET", owner?: string): Promise<Response> => {
    const res = await fetch(`${API}/${path}`, {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { authorization: `Bearer ${appJwt(appId, key)}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    });
    meter({ resource: "app", status: res.status, path: path.replace(/\/\d+\//, "/{id}/"), owner });
    if (!res.ok) throw new Error(`GitHub App ${res.status} for ${path.replace(/\/\d+\//, "/{id}/")}: ${errorDetail(await res.text(), 200)}`);
    return res;
  };

  let installations: Map<string, number> | null = null;
  let listedAt = 0;
  let listing: Promise<Map<string, number>> | null = null;
  const list = (): Promise<Map<string, number>> =>
    (listing ??= appCall("app/installations?per_page=100")
      .then(async (res) => {
        const rows = (await res.json()) as Array<{ id: number; account: { login: string } | null }>;
        installations = new Map(rows.flatMap((r) => (r.account ? [[r.account.login.toLowerCase(), r.id] as const] : [])));
        listedAt = Date.now();
        return installations;
      })
      .finally(() => (listing = null)));
  const installationOf = async (owner: string): Promise<number> => {
    const login = owner.toLowerCase();
    let map = installations ?? (await list());
    if (!map.has(login) && Date.now() - listedAt >= RELIST_EVERY_MS) map = await list();
    const id = map.get(login);
    if (id === undefined) throw new Error(`the GitHub App has no installation for ${owner}`);
    return id;
  };

  const tokens = new Map<string, { value: string; expiresAt: number }>();
  const minting = new Map<string, Promise<string>>();
  return {
    app: true,
    token(owner) {
      const login = owner.toLowerCase();
      const hit = tokens.get(login);
      if (hit && Date.now() < hit.expiresAt - RENEW_MARGIN_MS) return Promise.resolve(hit.value);
      let p = minting.get(login);
      if (!p) {
        p = installationOf(login)
          .then((id) => appCall(`app/installations/${id}/access_tokens`, "POST", login))
          .then(async (res) => {
            const body = (await res.json()) as { token: string; expires_at: string };
            tokens.set(login, { value: body.token, expiresAt: Date.parse(body.expires_at) });
            return body.token;
          })
          .finally(() => minting.delete(login));
        minting.set(login, p);
      }
      return p;
    },
    renew(owner, stale) {
      const login = owner.toLowerCase();
      if (tokens.get(login)?.value === stale) tokens.delete(login);
    },
  };
}

/** The App's id and key file when both are set, null when neither is; one without the other throws. */
export function appEnv(): { appId: string; keyFile: string } | null {
  const appId = process.env.INFLIGHT_APP_ID;
  const keyFile = process.env.INFLIGHT_APP_KEY_FILE;
  if (!appId && !keyFile) return null;
  if (!appId || !keyFile) throw new Error(`${appId ? "INFLIGHT_APP_KEY_FILE" : "INFLIGHT_APP_ID"} is not set: App mode needs both INFLIGHT_APP_ID and INFLIGHT_APP_KEY_FILE`);
  return { appId, keyFile };
}

/** App mode when INFLIGHT_APP_ID and INFLIGHT_APP_KEY_FILE are both set; otherwise the Mac's single token. */
export function credentialsFromEnv(meter: (entry: Record<string, unknown>) => void): Credentials {
  const app = appEnv();
  return app ? appCredentials(app.appId, app.keyFile, meter) : singleToken();
}
