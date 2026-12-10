import { useEffect, useMemo, useRef } from "react";
import { Terminal, Trash2 } from "lucide-react";
import type { LgStreamDone, LgStreamLine, LgStreamMeta } from "@/api/schemas";
import { CopyButton } from "@/components/common/copy-button";
import type { StreamPhase } from "@/components/looking-glass/mtr-types";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/use-locale";
import { useLiveNow } from "@/hooks/use-live-now";
import { formatDurationMs } from "@/lib/format";
import { cn } from "@/lib/utils";

interface StreamTerminalPanelProps {
  readonly phase: StreamPhase;
  readonly meta: LgStreamMeta | null;
  readonly lines: readonly LgStreamLine[];
  readonly done: LgStreamDone | null;
  readonly startedAtMs: number | null;
  readonly elapsedMs: number;
  readonly onClear: () => void;
}

export function StreamTerminalPanel({
  phase,
  meta,
  lines,
  done,
  startedAtMs,
  elapsedMs,
  onClear,
}: StreamTerminalPanelProps) {
  const { messages } = useLocale();
  const terminalEndRef = useRef<HTMLDivElement | null>(null);
  const isRunning = phase === "running";
  const liveNowMs = useLiveNow(isRunning, 100);

  useEffect(() => {
    if (lines.length > 0) {
      terminalEndRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [lines.length]);

  const fullText = useMemo(
    () => lines.map((line) => line.text).join("\n"),
    [lines],
  );

  const displayedElapsedMs =
    isRunning && startedAtMs !== null
      ? Math.max(elapsedMs, liveNowMs > 0 ? liveNowMs - startedAtMs : 0)
      : done && done.durationMs > 0
        ? done.durationMs
        : elapsedMs;

  const statusLabel: Record<StreamPhase, string> = {
    idle: messages.lg.streamIdle,
    running: messages.lg.streamRunning,
    completed: messages.lg.streamCompleted,
    stopped: messages.lg.streamStopped,
    failed: messages.lg.streamFailed,
  };

  return (
    <div className="terminal-surface overflow-hidden rounded-lg border border-border shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={cn(
                "size-2 rounded-full",
                phase === "running"
                  ? "animate-pulse bg-emerald-400"
                  : phase === "completed"
                    ? "bg-emerald-500"
                    : phase === "stopped"
                      ? "bg-amber-400"
                      : phase === "failed"
                        ? "bg-rose-500"
                        : "bg-zinc-500",
              )}
              aria-hidden="true"
            />
            <span className="text-zinc-200">{statusLabel[phase]}</span>
          </span>

          {meta ? (
            <>
              <span className="text-zinc-600" aria-hidden="true">
                |
              </span>
              <span className="text-zinc-300">
                {meta.tool} @ {meta.nodeId}
              </span>
              <span className="text-zinc-400">
                {meta.resolvedIp} ({meta.family})
              </span>
            </>
          ) : null}

          {phase !== "idle" ? (
            <>
              <span className="text-zinc-600" aria-hidden="true">
                |
              </span>
              <span className="text-zinc-400 tabular-nums">
                {messages.lg.duration} {formatDurationMs(displayedElapsedMs)}
              </span>
            </>
          ) : null}

          {done ? (
            <span className="text-zinc-400 tabular-nums">
              {messages.lg.exitCode} {done.exitCode}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {fullText ? (
            <CopyButton
              value={fullText}
              ariaLabel={messages.lg.copyOutput}
              label={messages.lg.copyOutput}
              variant="ghost"
              size="xs"
              className="text-zinc-300 hover:bg-white/10 hover:text-white"
            />
          ) : null}
          {lines.length > 0 || phase !== "idle" ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onClear}
              className="text-zinc-300 hover:bg-white/10 hover:text-white"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              <span>{messages.lg.clearOutput}</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div
        role="log"
        aria-live="polite"
        tabIndex={0}
        className="min-h-56 max-h-[26rem] overflow-auto p-4 font-mono text-xs leading-relaxed"
      >
        {lines.length === 0 ? (
          <div className="flex h-44 flex-col items-center justify-center gap-2 text-zinc-500">
            <Terminal className="size-5 opacity-60" aria-hidden="true" />
            <span>{messages.lg.streamRunning}...</span>
          </div>
        ) : (
          <div className="space-y-0.5">
            {lines.map((line) => (
              <div
                key={line.seq}
                className="flex gap-3 whitespace-pre-wrap break-all"
              >
                <span className="w-6 shrink-0 select-none text-right text-zinc-600 tabular-nums">
                  {line.seq}
                </span>
                <span className="text-zinc-100">{line.text}</span>
              </div>
            ))}
            <div ref={terminalEndRef} />
          </div>
        )}
      </div>
    </div>
  );
}
