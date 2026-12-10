export const LOCALES = [
  {
    key: "zh-CN",
    name: "简体中文",
    alpha2Code: "CN",
  },
  {
    key: "zh-TW",
    name: "繁體中文 (台灣)",
    alpha2Code: "TW",
  },
  {
    key: "zh-HK",
    name: "繁體中文 (香港)",
    alpha2Code: "HK",
  },
  {
    key: "en-US",
    name: "English",
    alpha2Code: "US",
  },
  {
    key: "ja-JP",
    name: "日本語",
    alpha2Code: "JP",
  },
  {
    key: "ko-KR",
    name: "한국어",
    alpha2Code: "KR",
  },
  {
    key: "ru-RU",
    name: "Русский",
    alpha2Code: "RU",
  },
  {
    key: "fr-FR",
    name: "Français",
    alpha2Code: "FR",
  },
  {
    key: "pt-BR",
    name: "Português (Brasil)",
    alpha2Code: "BR",
  },
] as const;

export type LocaleMeta = (typeof LOCALES)[number];
export type Locale = LocaleMeta["key"];
export type FlagAlpha2Code = LocaleMeta["alpha2Code"];

export const DEFAULT_LOCALE: Locale = "en-US";

const LOCALE_KEY_SET: ReadonlySet<string> = new Set(
  LOCALES.map((item) => item.key),
);

export function isSupportedLocale(value: string | null): value is Locale {
  return value !== null && LOCALE_KEY_SET.has(value);
}

export function matchLocaleTag(tag: string): Locale | null {
  const normalized = tag.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  for (const item of LOCALES) {
    if (item.key.toLowerCase() === normalized) {
      return item.key;
    }
  }

  if (normalized.startsWith("zh")) {
    if (normalized.includes("hk") || normalized.includes("mo")) {
      return "zh-HK";
    }
    if (normalized.includes("tw") || normalized.includes("hant")) {
      return "zh-TW";
    }
    return "zh-CN";
  }

  const primary = normalized.split("-")[0];
  if (primary === "en") return "en-US";
  if (primary === "ja") return "ja-JP";
  if (primary === "ko") return "ko-KR";
  if (primary === "ru") return "ru-RU";
  if (primary === "fr") return "fr-FR";
  if (primary === "pt") return "pt-BR";

  return null;
}

export function detectBrowserLocale(): Locale {
  if (typeof navigator === "undefined") {
    return DEFAULT_LOCALE;
  }

  const candidates =
    navigator.languages && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const matched = matchLocaleTag(candidate);
    if (matched) {
      return matched;
    }
  }

  return DEFAULT_LOCALE;
}
