import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/use-locale";
import { copyTextToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

type CopyStatus = "idle" | "copied" | "failed";

interface CopyButtonProps {
  readonly value: string;
  readonly ariaLabel: string;
  readonly label?: string;
  readonly variant?: "ghost" | "outline" | "secondary";
  readonly size?: "xs" | "sm" | "icon-xs" | "icon-sm";
  readonly className?: string;
}

let lastAnnouncement = "";

export function CopyButton({
  value,
  ariaLabel,
  label,
  variant = "ghost",
  size = "icon-xs",
  className,
}: CopyButtonProps) {
  const { messages } = useLocale();
  const [status, setStatus] = useState<CopyStatus>("idle");
  const [announcement, setAnnouncement] = useState("");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    const ok = await copyTextToClipboard(value);
    const nextStatus: CopyStatus = ok ? "copied" : "failed";
    setStatus(nextStatus);

    let text = ok ? messages.common.copied : messages.common.copyFailed;
    if (text === lastAnnouncement) {
      text += "\u00A0";
    }
    lastAnnouncement = text;
    setAnnouncement(text);

    timerRef.current = window.setTimeout(() => {
      setStatus("idle");
      setAnnouncement("");
      timerRef.current = null;
    }, 1800);
  }, [value, messages.common.copied, messages.common.copyFailed]);

  const displayedLabel = label
    ? status === "copied"
      ? messages.common.copied
      : status === "failed"
        ? messages.common.copyFailed
        : label
    : undefined;

  const iconTitle =
    status === "copied"
      ? messages.common.copied
      : status === "failed"
        ? messages.common.copyFailed
        : ariaLabel;

  return (
    <span className="relative inline-flex items-center">
      <Button
        type="button"
        variant={variant}
        size={label ? (size === "icon-xs" ? "xs" : "sm") : size}
        aria-label={label ? undefined : ariaLabel}
        title={label ? undefined : iconTitle}
        onClick={handleCopy}
        className={cn(
          "min-h-6 min-w-6 shrink-0 text-muted-foreground hover:text-foreground",
          status === "copied" &&
            "text-emerald-600 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-400",
          status === "failed" &&
            "text-rose-600 hover:text-rose-600 dark:text-rose-400 dark:hover:text-rose-400",
          className,
        )}
      >
        {status === "copied" ? (
          <Check className="size-3.5" aria-hidden="true" />
        ) : status === "failed" ? (
          <AlertCircle className="size-3.5" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
        {displayedLabel ? <span>{displayedLabel}</span> : null}
      </Button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </span>
  );
}
