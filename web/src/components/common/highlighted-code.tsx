import {
  Fragment,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import {
  ensureHighlighter,
  isHighlighterReady,
  tokenizeCodeSync,
  type HighlightLanguage,
  type HighlightToken,
} from "@/lib/shiki";
import { cn } from "@/lib/utils";

interface HighlightedCodeProps {
  readonly code: string;
  readonly lang: HighlightLanguage;
  readonly className?: string;
}

function toTokenStyle(token: HighlightToken): CSSProperties | undefined {
  if (
    !token.color &&
    !token.bgColor &&
    !token.fontStyle &&
    !token.fontWeight &&
    !token.textDecoration
  ) {
    return undefined;
  }

  const style: CSSProperties = {};
  if (token.color) {
    style.color = token.color;
  }
  if (token.bgColor) {
    style.backgroundColor = token.bgColor;
  }
  if (token.fontStyle) {
    style.fontStyle = token.fontStyle;
  }
  if (token.fontWeight) {
    style.fontWeight = token.fontWeight;
  }
  if (token.textDecoration) {
    style.textDecoration = token.textDecoration;
  }
  return style;
}

export function HighlightedCode({
  code,
  lang,
  className,
}: HighlightedCodeProps) {
  const [ready, setReady] = useState<boolean>(() => isHighlighterReady());

  useEffect(() => {
    if (ready) {
      return;
    }

    let cancelled = false;
    void ensureHighlighter()
      .then(() => {
        if (!cancelled) {
          setReady(true);
        }
      })
      .catch((error: Error) => {
        console.error(
          `[shiki] Failed to load highlighter for "${lang}":`,
          error,
        );
      });

    return () => {
      cancelled = true;
    };
  }, [lang, ready]);

  const highlightedLines = useMemo(() => {
    if (!ready) {
      return null;
    }
    try {
      return tokenizeCodeSync(code, lang);
    } catch (error) {
      console.error(`[shiki] Failed to tokenize "${lang}" snippet:`, error);
      return null;
    }
  }, [code, lang, ready]);

  return (
    <pre
      tabIndex={0}
      className={cn(
        "overflow-x-auto p-3 font-mono text-xs leading-relaxed text-zinc-100",
        className,
      )}
    >
      <code>
        {highlightedLines
          ? highlightedLines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {line.map((token) => (
                  <span key={token.offset} style={toTokenStyle(token)}>
                    {token.content}
                  </span>
                ))}
                {lineIndex < highlightedLines.length - 1 ? "\n" : null}
              </Fragment>
            ))
          : code}
      </code>
    </pre>
  );
}
