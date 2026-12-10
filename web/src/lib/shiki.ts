import type { HighlighterCore, ThemedToken } from "@shikijs/core";

export type HighlightLanguage = "ini" | "bird2";

export type HighlightTextDecoration =
  | "underline"
  | "line-through"
  | "underline line-through";

export interface HighlightToken {
  readonly content: string;
  readonly offset: number;
  readonly color?: string;
  readonly bgColor?: string;
  readonly fontStyle?: "italic";
  readonly fontWeight?: "bold";
  readonly textDecoration?: HighlightTextDecoration;
}

export type HighlightedLines = readonly (readonly HighlightToken[])[];

interface LoadedHighlighter {
  readonly instance: HighlighterCore;
  readonly getTokenStyleObject: (token: ThemedToken) => Record<string, string>;
}

const THEME_NAME = "github-dark-default";

/**
 * WireGuard configs follow wg-quick / systemd-style INI syntax.
 * Shiki's built-in `systemd` grammar anchors keys to line start, avoiding false
 * positives on trailing `=` in Base64 WireGuard keys and `sysctl key=val` args.
 */
const SHIKI_LANG_MAP: Record<HighlightLanguage, string> = {
  ini: "systemd",
  bird2: "bird2",
};

let loaded: LoadedHighlighter | null = null;
let loadingPromise: Promise<LoadedHighlighter> | null = null;

function parseTextDecoration(
  raw: string | undefined,
): HighlightTextDecoration | undefined {
  if (
    raw === "underline" ||
    raw === "line-through" ||
    raw === "underline line-through"
  ) {
    return raw;
  }
  return undefined;
}

function normalizeToken(
  token: ThemedToken,
  getTokenStyleObject: (token: ThemedToken) => Record<string, string>,
): HighlightToken {
  const styles = getTokenStyleObject(token);
  const textDecoration = parseTextDecoration(styles["text-decoration"]);

  return {
    content: token.content,
    offset: token.offset,
    ...(styles.color ? { color: styles.color } : {}),
    ...(styles["background-color"]
      ? { bgColor: styles["background-color"] }
      : {}),
    ...(styles["font-style"] === "italic" ? { fontStyle: "italic" } : {}),
    ...(styles["font-weight"] === "bold" ? { fontWeight: "bold" } : {}),
    ...(textDecoration ? { textDecoration } : {}),
  };
}

export function isHighlighterReady(): boolean {
  return loaded !== null;
}

export async function ensureHighlighter(): Promise<void> {
  if (loaded) {
    return;
  }
  await loadHighlighter();
}

async function loadHighlighter(): Promise<LoadedHighlighter> {
  if (loaded) {
    return loaded;
  }
  if (!loadingPromise) {
    loadingPromise = (async () => {
      try {
        const [
          { createHighlighterCore, getTokenStyleObject },
          { createJavaScriptRegexEngine },
          { default: systemdLang },
          { default: bird2Lang },
          { default: githubDarkDefault },
        ] = await Promise.all([
          import("@shikijs/core"),
          import("@shikijs/engine-javascript"),
          import("@shikijs/langs/systemd"),
          import("@shikijs/langs/bird2"),
          import("@shikijs/themes/github-dark-default"),
        ]);

        const instance = await createHighlighterCore({
          themes: [githubDarkDefault],
          langs: [systemdLang, bird2Lang],
          engine: createJavaScriptRegexEngine(),
        });

        const nextLoaded: LoadedHighlighter = {
          instance,
          getTokenStyleObject,
        };
        loaded = nextLoaded;
        return nextLoaded;
      } catch (error) {
        loadingPromise = null;
        throw new Error("Failed to initialize Shiki syntax highlighter", {
          cause: error,
        });
      }
    })();
  }
  return loadingPromise;
}

export function preloadHighlighter(): void {
  if (loaded || loadingPromise) {
    return;
  }
  void ensureHighlighter().catch((error: Error) => {
    console.error("[shiki] Preload failed:", error);
  });
}

export function tokenizeCodeSync(
  code: string,
  lang: HighlightLanguage,
): HighlightedLines | null {
  if (!loaded) {
    return null;
  }

  const { instance, getTokenStyleObject } = loaded;
  const result = instance.codeToTokens(code, {
    lang: SHIKI_LANG_MAP[lang],
    theme: THEME_NAME,
  });

  return result.tokens.map((line) =>
    line.map((token) => normalizeToken(token, getTokenStyleObject)),
  );
}
