import type { Locale } from "./config";
import { enUSMessages } from "./en-US";
import type { Messages } from "./types";

const loadedMessages = new Map<Locale, Messages>([["en-US", enUSMessages]]);
const inflightLoads = new Map<Locale, Promise<Messages>>();

type LocaleImporter = () => Promise<Messages>;

const LOCALE_IMPORTERS: Record<Locale, LocaleImporter> = {
  "en-US": () => Promise.resolve(enUSMessages),
  "zh-CN": () => import("./zh-CN").then((mod) => mod.zhCNMessages),
  "zh-TW": () => import("./zh-TW").then((mod) => mod.zhTWMessages),
  "zh-HK": () => import("./zh-HK").then((mod) => mod.zhHKMessages),
  "ja-JP": () => import("./ja-JP").then((mod) => mod.jaJPMessages),
  "ko-KR": () => import("./ko-KR").then((mod) => mod.koKRMessages),
  "ru-RU": () => import("./ru-RU").then((mod) => mod.ruRUMessages),
  "fr-FR": () => import("./fr-FR").then((mod) => mod.frFRMessages),
  "pt-BR": () => import("./pt-BR").then((mod) => mod.ptBRMessages),
};

export function getCachedMessages(locale: Locale): Messages | null {
  return loadedMessages.get(locale) ?? null;
}

export function getFallbackMessages(): Messages {
  return enUSMessages;
}

export async function loadMessages(locale: Locale): Promise<Messages> {
  const cached = loadedMessages.get(locale);
  if (cached) {
    return cached;
  }

  const inflight = inflightLoads.get(locale);
  if (inflight) {
    return inflight;
  }

  const promise = LOCALE_IMPORTERS[locale]()
    .then((messages) => {
      loadedMessages.set(locale, messages);
      inflightLoads.delete(locale);
      return messages;
    })
    .catch((error: Error) => {
      inflightLoads.delete(locale);
      throw new Error(`Failed to load locale bundle "${locale}"`, {
        cause: error,
      });
    });

  inflightLoads.set(locale, promise);
  return promise;
}

export function preloadMessages(locale: Locale): void {
  if (loadedMessages.has(locale) || inflightLoads.has(locale)) {
    return;
  }
  void loadMessages(locale).catch((error: Error) => {
    console.error(`[i18n] Preload failed for "${locale}":`, error);
  });
}
