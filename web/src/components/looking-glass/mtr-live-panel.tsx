import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Check, Square } from "lucide-react";
import type { LgStreamProgressPhase } from "@/api/schemas";
import {
  getRoutePalette,
  type MtrNodeRunState,
} from "@/components/looking-glass/mtr-types";
import { useLocale } from "@/context/use-locale";
import { useLiveNow } from "@/hooks/use-live-now";
import { formatDurationMs } from "@/lib/format";
import { cn } from "@/lib/utils";

const BRAILLE_FRAMES: readonly string[] = [
  "⠋",
  "⠙",
  "⠹",
  "⠸",
  "⠼",
  "⠴",
  "⠦",
  "⠧",
  "⠇",
  "⠏",
];

const PHASE_TO_STEP: Record<LgStreamProgressPhase, number> = {
  resolve: 1,
  trace: 2,
  lookup: 3,
  result: 4,
};

interface MtrLivePanelProps {
  readonly runs: readonly MtrNodeRunState[];
  readonly nodeOrder: readonly string[];
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === "undefined") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

function computeRunProgressPct(
  run: MtrNodeRunState,
  liveElapsedMs: number,
): number {
  if (run.result !== null || run.phase === "completed") {
    return 100;
  }
  const elapsed = Math.max(liveElapsedMs, run.progress?.elapsedMs ?? 0);
  const limit = Math.max(run.progress?.timeLimitMs ?? 15_000, 1_500);
  const ratio = Math.min(1, elapsed / limit);

  if (!run.progress) {
    return Math.min(92, Math.max(6, Math.round(8 + ratio * 80)));
  }

  switch (run.progress.phase) {
    case "resolve":
      return Math.min(18, Math.max(8, Math.round(10 + ratio * 8)));
    case "trace":
      return Math.min(86, Math.max(20, Math.round(18 + ratio * 68)));
    case "lookup":
      return Math.min(94, Math.max(88, Math.round(88 + ratio * 6)));
    case "result":
      return 96;
  }
}

function computeRunStep(run: MtrNodeRunState): number {
  if (run.result !== null || run.phase === "completed") {
    return 5;
  }
  if (run.progress) {
    return PHASE_TO_STEP[run.progress.phase];
  }
  return run.phase === "running" ? 1 : 0;
}

export function MtrLivePanel({ runs, nodeOrder }: MtrLivePanelProps) {
  const { messages } = useLocale();
  const reducedMotion = usePrefersReducedMotion();
  const [frameIndex, setFrameIndex] = useState(0);

  const anyRunning = runs.some((run) => run.phase === "running");
  const liveNowMs = useLiveNow(anyRunning, 100);

  useEffect(() => {
    if (!anyRunning || reducedMotion) {
      return;
    }
    const timer = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % BRAILLE_FRAMES.length);
    }, 80);
    return () => window.clearInterval(timer);
  }, [anyRunning, reducedMotion]);

  const spinnerChar = reducedMotion
    ? "◐"
    : (BRAILLE_FRAMES[frameIndex] ?? "⠋");

  const steps: readonly {
    readonly step: number;
    readonly phase: LgStreamProgressPhase;
    readonly label: string;
  }[] = [
    { step: 1, phase: "resolve", label: messages.lg.mtrStepResolve },
    { step: 2, phase: "trace", label: messages.lg.mtrStepTrace },
    { step: 3, phase: "lookup", label: messages.lg.mtrStepLookup },
    { step: 4, phase: "result", label: messages.lg.mtrStepResult },
  ];

  const aggregateActiveStep = useMemo(() => {
    if (runs.length === 0) {
      return 0;
    }
    const runningSteps = runs
      .filter((r) => r.phase === "running")
      .map((r) => computeRunStep(r));
    if (runningSteps.length > 0) {
      return Math.min(...runningSteps);
    }
    const allFinished = runs.every(
      (r) => r.phase === "completed" || r.result !== null,
    );
    if (allFinished) {
      return 5;
    }
    return Math.max(...runs.map((r) => computeRunStep(r)));
  }, [runs]);

  const recentLines = useMemo(() => {
    const merged: {
      readonly key: string;
      readonly nodeName: string;
      readonly text: string;
    }[] = [];
    for (const run of runs) {
      const tail = run.lines.slice(-2);
      for (const line of tail) {
        merged.push({
          key: `${run.nodeId}-${line.seq}`,
          nodeName: run.nodeName,
          text: line.text,
        });
      }
    }
    return merged.slice(-4);
  }, [runs]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="terminal-surface overflow-hidden rounded-lg border border-border shadow-2xs"
    >
      {/* Top 4-Step xmtr CLI Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2.5 font-mono text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {steps.map((item, idx) => {
            const isCompleted = aggregateActiveStep > item.step;
            const isActive = aggregateActiveStep === item.step && anyRunning;
            return (
              <div key={item.phase} className="inline-flex items-center gap-1.5">
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 transition-colors",
                    isCompleted
                      ? "text-emerald-400"
                      : isActive
                        ? "font-medium text-cyan-300"
                        : "text-zinc-500",
                  )}
                >
                  <span
                    className="inline-flex w-3.5 justify-center"
                    aria-hidden="true"
                  >
                    {isCompleted ? (
                      <Check className="size-3.5" />
                    ) : isActive ? (
                      <span>{spinnerChar}</span>
                    ) : (
                      <span>○</span>
                    )}
                  </span>
                  <span className="tabular-nums">
                    {item.step}. {item.label}
                  </span>
                </span>
                {idx < steps.length - 1 ? (
                  <span
                    className={cn(
                      "select-none text-[11px]",
                      isCompleted ? "text-emerald-500/50" : "text-zinc-700",
                    )}
                    aria-hidden="true"
                  >
                    ─
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>

        <span className="text-[11px] text-zinc-400 tabular-nums">
          xmtr --mode dn42
        </span>
      </div>

      {/* Per-Route Progress Rows */}
      <div className="divide-y divide-white/[0.06] px-4 py-2 font-mono text-xs">
        {runs.map((run) => {
          const paletteIndex = Math.max(0, nodeOrder.indexOf(run.nodeId));
          const palette = getRoutePalette(paletteIndex);
          const isComplete = run.phase === "completed" || run.result !== null;
          const isFailed = run.phase === "failed";
          const isStopped = run.phase === "stopped";
          const isRunning = run.phase === "running";
          const liveElapsedMs = isRunning
            ? Math.max(
                run.elapsedMs,
                run.progress?.elapsedMs ?? 0,
                liveNowMs > 0 ? liveNowMs - run.startedAtMs : 0,
              )
            : run.elapsedMs;
          const pct = computeRunProgressPct(run, liveElapsedMs);
          const familyTag =
            run.result?.family ?? run.meta?.family ?? undefined;
          const protocolTag = run.result?.protocol ?? "icmp";
          const shownDuration =
            run.result?.durationMs ??
            run.done?.durationMs ??
            (isRunning
              ? liveElapsedMs
              : Math.max(run.elapsedMs, run.progress?.elapsedMs ?? 0));

          return (
            <div
              key={run.nodeId}
              className="grid grid-cols-1 items-center gap-2.5 py-2.5 md:grid-cols-12"
            >
              {/* Node + Target Identity */}
              <div className="flex min-w-0 items-center gap-2 md:col-span-4">
                <span
                  className={cn(
                    "inline-flex w-4 shrink-0 justify-center",
                    isComplete
                      ? "text-emerald-400"
                      : isFailed
                        ? "text-rose-400"
                        : isStopped
                          ? "text-amber-400"
                          : "text-cyan-300",
                  )}
                  aria-hidden="true"
                >
                  {isComplete ? (
                    <Check className="size-3.5" />
                  ) : isFailed ? (
                    <AlertCircle className="size-3.5" />
                  ) : isStopped ? (
                    <Square className="size-2.5 fill-current" />
                  ) : (
                    <span>{spinnerChar}</span>
                  )}
                </span>

                <span className="inline-flex shrink-0 items-center gap-1.5 rounded border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-zinc-100">
                  <span
                    className={cn("size-1.5 rounded-full", palette.dotClass)}
                    aria-hidden="true"
                  />
                  <span>{run.nodeName}</span>
                </span>

                <span
                  className="truncate text-[11px] text-zinc-300 tabular-nums"
                  title={run.meta?.resolvedIp || run.target}
                >
                  {run.target}
                </span>

                {familyTag ? (
                  <span className="hidden shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 uppercase xl:inline-block">
                    {familyTag === "ipv6" ? "v6" : "v4"} {protocolTag}
                  </span>
                ) : null}
              </div>

              {/* Segmented Glint Progress Bar */}
              <div className="flex items-center gap-2.5 md:col-span-4">
                <div
                  className="relative h-2.5 flex-1 overflow-hidden rounded-xs border border-white/10 bg-zinc-900/90"
                  role="progressbar"
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={run.nodeName}
                >
                  <div
                    className={cn(
                      "relative h-full overflow-hidden transition-[width] duration-200 ease-out",
                      isComplete
                        ? "bg-emerald-500"
                        : isFailed
                          ? "bg-rose-500/80"
                          : isStopped
                            ? "bg-amber-500/80"
                            : palette.barClass,
                    )}
                    style={{ width: `${pct}%` }}
                  >
                    {isRunning ? (
                      <div
                        aria-hidden="true"
                        className="xmtr-glint absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/45 to-transparent"
                      />
                    ) : null}
                  </div>
                  {/* Subtle block grid overlay */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 opacity-25"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(to right, transparent 0, transparent 7px, rgba(0,0,0,0.8) 7px, rgba(0,0,0,0.8) 9px)",
                    }}
                  />
                </div>
                <span className="w-8 shrink-0 text-right text-[11px] text-zinc-400 tabular-nums">
                  {pct}%
                </span>
              </div>

              {/* Live Status Text */}
              <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums md:col-span-4 md:justify-end">
                {isComplete && run.result ? (
                  <span className="truncate text-emerald-400">
                    {run.result.reached
                      ? messages.lg.mtrReached
                      : messages.lg.mtrUnreachable}{" "}
                    · {run.result.rounds} {messages.lg.mtrRounds} ·{" "}
                    {formatDurationMs(shownDuration)}
                  </span>
                ) : isFailed ? (
                  <span className="truncate text-rose-400">
                    {run.error
                      ? messages.errors[run.error.code]
                      : messages.lg.streamFailed}
                  </span>
                ) : isStopped ? (
                  <span className="text-amber-400">
                    {messages.lg.streamStopped} ·{" "}
                    {formatDurationMs(shownDuration)}
                  </span>
                ) : (
                  <span className="truncate text-zinc-300">
                    {run.progress?.detail || messages.lg.streamRunning} ·{" "}
                    <span className="text-zinc-400">
                      {formatDurationMs(shownDuration)}
                    </span>
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Subtle Live Progress Line Tail (while running) */}
      {anyRunning && recentLines.length > 0 ? (
        <div className="border-t border-white/10 bg-black/25 px-4 py-2 font-mono text-[11px] leading-relaxed text-zinc-400">
          {recentLines.map((item) => (
            <div key={item.key} className="truncate">
              {runs.length > 1 ? (
                <span className="mr-2 text-zinc-500">[{item.nodeName}]</span>
              ) : null}
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
