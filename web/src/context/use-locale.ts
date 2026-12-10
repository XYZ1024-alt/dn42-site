import { createContext, useContext } from "react";
import type { Locale, Messages } from "@/i18n/types";

export interface LocaleContextValue {
  readonly locale: Locale;
  readonly messages: Messages;
  readonly isPending: boolean;
  readonly setLocale: (next: Locale) => void;
}

export const LocaleContext = createContext<LocaleContextValue | null>(null);

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) {
    throw new Error("useLocale must be used within LocaleProvider");
  }
  return ctx;
}
