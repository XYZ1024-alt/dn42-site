import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ThemeContext,
  type ResolvedTheme,
  type ThemeContextValue,
  type ThemePreference,
} from "./use-theme";

const STORAGE_KEY = "dn42-color-scheme";
const MEDIA_QUERY = "(prefers-color-scheme: dark)";

function readStoredPreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "light" || raw === "dark") {
      return raw;
    }
  } catch {
    // Storage access blocked.
  }
  return "system";
}

function readSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined") {
    return "light";
  }
  return window.matchMedia(MEDIA_QUERY).matches ? "dark" : "light";
}

function applyThemeToDocument(
  preference: ThemePreference,
  resolved: ResolvedTheme,
): void {
  document.documentElement.classList.toggle("dark", resolved === "dark");
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute(
      "content",
      preference === "system" ? "light dark" : preference,
    );
  }
}

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const [preference, setPreference] = useState<ThemePreference>(() =>
    readStoredPreference(),
  );
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() =>
    readSystemTheme(),
  );

  const resolvedTheme: ResolvedTheme =
    preference === "system" ? systemTheme : preference;

  useEffect(() => {
    applyThemeToDocument(preference, resolvedTheme);
  }, [preference, resolvedTheme]);

  useEffect(() => {
    const media = window.matchMedia(MEDIA_QUERY);
    const onMediaChange = (event: MediaQueryListEvent) => {
      setSystemTheme(event.matches ? "dark" : "light");
    };
    media.addEventListener("change", onMediaChange);

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setPreference(readStoredPreference());
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      media.removeEventListener("change", onMediaChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const toggleTheme = useCallback(() => {
    const currentResolved: ResolvedTheme =
      preference === "system" ? systemTheme : preference;
    const target: ResolvedTheme = currentResolved === "dark" ? "light" : "dark";
    const nextPreference: ThemePreference =
      target === systemTheme ? "system" : target;

    setPreference(nextPreference);
    try {
      if (nextPreference === "system") {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, nextPreference);
      }
    } catch {
      // Ignore storage persistence errors.
    }
  }, [preference, systemTheme]);

  const value = useMemo<ThemeContextValue>(
    () => ({ preference, resolvedTheme, toggleTheme }),
    [preference, resolvedTheme, toggleTheme],
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}
