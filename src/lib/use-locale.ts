import { useSyncExternalStore } from "react";
import { getLocale, type Locale, subscribeLocale } from "./i18n.ts";

/** The current language; the calling component re-renders when it changes. */
export const useLocale = (): Locale => useSyncExternalStore(subscribeLocale, getLocale);
