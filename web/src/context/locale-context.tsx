import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  detectBrowserLocale,
  isSupportedLocale,
  type Locale,
} from "@/i18n/config";
import {
  getCachedMessages,
  getFallbackMessages,
  loadMessages,
} from "@/i18n/loader";
import type { Messages } from "@/i18n/types";
import { LocaleContext, type LocaleContextValue } from "./use-locale";

const STORAGE_KEY = "dn42-locale";

function readInitialLocale(): Locale {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (isSupportedLocale(raw)) {
      return raw;
    }
  } catch {
    // Storage access blocked.
  }
  return detectBrowserLocale();
}

export function LocaleProvider({ children }: { readonly children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => readInitialLocale());
  const [messages, setMessages] = useState<Messages>(
    () => getCachedMessages(locale) ?? getFallbackMessages(),
  );
  const [isPending, setIsPending] = useState<boolean>(
    () => getCachedMessages(locale) === null,
  );
  const requestSeqRef = useRef(0);

  const applyLocale = useCallback((next: Locale, persist: boolean) => {
    const cached = getCachedMessages(next);
    const seq = ++requestSeqRef.current;

    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage persistence errors.
      }
    }

    if (cached) {
      setIsPending(false);
      startTransition(() => {
        setLocaleState(next);
        setMessages(cached);
      });
      return;
    }

    setIsPending(true);
    void loadMessages(next)
      .then((loaded) => {
        if (requestSeqRef.current !== seq) {
          return;
        }
        setIsPending(false);
        startTransition(() => {
          setLocaleState(next);
          setMessages(loaded);
        });
      })
      .catch((error: Error) => {
        if (requestSeqRef.current !== seq) {
          return;
        }
        setIsPending(false);
        console.error(`[i18n] Failed to switch locale to "${next}":`, error);
      });
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    if (getCachedMessages(locale) !== null) {
      return;
    }

    let cancelled = false;
    const seq = ++requestSeqRef.current;

    void loadMessages(locale)
      .then((loaded) => {
        if (cancelled || requestSeqRef.current !== seq) {
          return;
        }
        setIsPending(false);
        startTransition(() => {
          setMessages(loaded);
        });
      })
      .catch((error: Error) => {
        if (cancelled || requestSeqRef.current !== seq) {
          return;
        }
        setIsPending(false);
        console.error(
          `[i18n] Failed to load initial locale "${locale}":`,
          error,
        );
      });

    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) {
        return;
      }
      const next = isSupportedLocale(event.newValue)
        ? event.newValue
        : detectBrowserLocale();
      applyLocale(next, false);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [applyLocale]);

  const setLocale = useCallback(
    (next: Locale) => {
      applyLocale(next, true);
    },
    [applyLocale],
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      messages,
      isPending,
      setLocale,
    }),
    [isPending, locale, messages, setLocale],
  );

  return (
    <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
  );
}
