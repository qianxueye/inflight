import { en, type Messages } from "../locales/en.ts";
import { zhCN } from "../locales/zh-CN.ts";
import type { TextRef } from "../model.ts";

export type Locale = "en" | "zh-CN";
export type { Messages };
export type MessageKey = keyof Messages;
/** Keys whose text takes no parameters, for tables that map a union to a message. */
export type PlainKey = { [K in MessageKey]: Messages[K] extends string ? K : never }[MessageKey];
type ParamsOf<K extends MessageKey> = Messages[K] extends (p: infer P) => string ? [params: P] : [];

const CATALOGS: Record<Locale, Messages> = { en, "zh-CN": zhCN };
const STORAGE_KEY = "inflight:lang";

interface Page {
  document: { documentElement: { lang: string } };
  location: { search: string; hash: string };
  history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  navigator: { language?: string };
}
/** The browser's globals; null in Node, where the collector and the tests load this module. */
const page = "document" in globalThis ? (globalThis as unknown as Page) : null;

const parse = (v: string | null | undefined): Locale | null => {
  const s = v?.trim().toLowerCase();
  return !s ? null : s.startsWith("zh") ? "zh-CN" : s.startsWith("en") ? "en" : null;
};

function stored(p: Page): string | null {
  try {
    return p.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** `?lang=`, then the saved choice, then the browser's language; English outside a browser. */
function initial(): Locale {
  if (!page) return "en";
  return parse(new URLSearchParams(page.location.search).get("lang")) ?? parse(stored(page)) ?? (parse(page.navigator.language) === "zh-CN" ? "zh-CN" : "en");
}

let current: Locale = initial();
const listeners = new Set<() => void>();
if (page) page.document.documentElement.lang = current;

export const getLocale = (): Locale => current;

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Switch the language; in a browser the choice is saved and replaces any `?lang=`, so a reload keeps it. */
export function setLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  if (page) {
    try {
      page.localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // Storage refused (private mode, quota): the switch still holds for this page.
    }
    const { search, hash } = page.location;
    if (/[?&]lang=/.test(search)) page.history.replaceState(page.history.state, "", search.replace(/([?&]lang=)[^&]*/, `$1${locale}`) + hash);
    page.document.documentElement.lang = locale;
  }
  for (const l of listeners) l();
}

const render = (catalog: Messages, key: MessageKey, params: unknown): string => {
  const m = catalog[key] as string | ((p: unknown) => string);
  return typeof m === "function" ? m(params) : m;
};

/** The message for `key` in the current language. */
export function t<K extends MessageKey>(key: K, ...params: ParamsOf<K>): string {
  return render(CATALOGS[current], key, params[0]);
}

/** A collector's text as a catalog key and its parameters, so the snapshot carries no language. */
export const textRef = <K extends MessageKey>(code: K, ...params: ParamsOf<K>): TextRef => (params.length ? { code, params: params[0] as TextRef["params"] } : { code });

/** The English for a text reference: the plain field a snapshot keeps beside it. */
export const english = (ref: TextRef): string => render(en, ref.code as MessageKey, ref.params);

/** A text reference in the current language; a code this build does not know keeps the snapshot's own text. */
export const say = (ref: TextRef | undefined, fallback: string): string =>
  ref && Object.hasOwn(en, ref.code) ? render(CATALOGS[current], ref.code as MessageKey, ref.params) : fallback;
