import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Globe,
  Network,
  Play,
  Route,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  queryLgRoute,
  streamLgCommand,
  useNetworkInfo,
  useNetworkStatus,
  type ApiClientError,
} from "@/api/client";
import type {
  LgRouteResponse,
  LgStreamDone,
  LgStreamLine,
  LgStreamMeta,
  LgTool,
  NodeStatus,
  RouteEntry,
} from "@/api/schemas";
import { CopyButton } from "@/components/common/copy-button";
import { MtrLivePanel } from "@/components/looking-glass/mtr-live-panel";
import {
  MtrResultView,
  type MtrNodeTabItem,
} from "@/components/looking-glass/mtr-result-view";
import {
  getRoutePalette,
  type HighlightedHopRef,
  type MtrNodeRunState,
  type StreamPhase,
} from "@/components/looking-glass/mtr-types";
import { Skeleton } from "@/components/ui/skeleton";

const loadMtrRouteMap = () => import("@/components/looking-glass/mtr-route-map");
const MtrRouteMap = lazy(() =>
  loadMtrRouteMap().then((mod) => ({ default: mod.MtrRouteMap })),
);
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useLocale } from "@/context/use-locale";
import { formatDurationMs, formatTimestamp } from "@/lib/format";
import { cn } from "@/lib/utils";

type RouteViewMode = "structured" | "raw";

const TARGET_EXAMPLES: readonly string[] = [
  "172.20.0.53",
  "fd42:d42:d42:54::1",
  "wiki.dn42",
];

function RouteEntryCard({ entry }: { readonly entry: RouteEntry }) {
  const { messages } = useLocale();
  const hasCommunities =
    entry.communities.length > 0 || entry.largeCommunities.length > 0;

  return (
    <div
      className={cn(
        "rounded-lg border p-4 transition-colors",
        entry.primary
          ? "border-emerald-500/35 bg-emerald-500/[0.04] dark:bg-emerald-500/[0.06]"
          : "border-border bg-card",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {entry.primary ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              {messages.lg.primaryBadge}
            </span>
          ) : null}
          <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
            {entry.prefix}
          </span>
          <Badge variant="outline" className="font-mono text-[11px]">
            {entry.protocol}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
          <span>
            {messages.lg.prefShort} {entry.preference}
          </span>
          {entry.localPref > 0 ? (
            <span>
              {messages.lg.localPrefShort} {entry.localPref}
            </span>
          ) : null}
          {entry.med > 0 ? (
            <span>
              {messages.lg.medShort} {entry.med}
            </span>
          ) : null}
          {entry.origin ? (
            <span>
              {messages.lg.originShort} {entry.origin}
            </span>
          ) : null}
          {entry.age ? (
            <span>
              {messages.lg.ageLabel} {entry.age}
            </span>
          ) : null}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border/70 pt-3 md:grid-cols-2">
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">
            {messages.lg.colNextHop}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-foreground tabular-nums">
            {entry.via ? (
              <span>
                <span className="text-muted-foreground">
                  {messages.lg.viaLabel}{" "}
                </span>
                {entry.via}
              </span>
            ) : null}
            {entry.interface ? (
              <span>
                <span className="text-muted-foreground">
                  {messages.lg.interfaceLabel}{" "}
                </span>
                {entry.interface}
              </span>
            ) : null}
            {entry.from ? (
              <span className="text-muted-foreground">from {entry.from}</span>
            ) : null}
            {!entry.via && !entry.interface && !entry.from ? (
              <span className="text-muted-foreground">
                {messages.common.noData}
              </span>
            ) : null}
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">
            {messages.lg.colAsPath}
          </div>
          {entry.asPath.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {entry.asPath.map((asn, idx) => (
                <span
                  key={`${asn}-${idx}`}
                  className="inline-flex items-center gap-1"
                >
                  <span className="rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground tabular-nums">
                    AS{asn}
                  </span>
                  {idx < entry.asPath.length - 1 ? (
                    <ArrowRight
                      className="size-3 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : null}
                </span>
              ))}
            </div>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">
              {messages.common.noData}
            </span>
          )}
        </div>
      </div>

      {hasCommunities ? (
        <div className="mt-3 space-y-1 border-t border-border/70 pt-2.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            {messages.lg.colCommunities}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {entry.communities.map((comm) => (
              <span
                key={`c-${comm}`}
                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                {comm}
              </span>
            ))}
            {entry.largeCommunities.map((comm) => (
              <span
                key={`lc-${comm}`}
                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                {comm}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface StreamTerminalPanelProps {
  readonly phase: StreamPhase;
  readonly meta: LgStreamMeta | null;
  readonly lines: readonly LgStreamLine[];
  readonly done: LgStreamDone | null;
  readonly elapsedMs: number;
  readonly onClear: () => void;
}

function StreamTerminalPanel({
  phase,
  meta,
  lines,
  done,
  elapsedMs,
  onClear,
}: StreamTerminalPanelProps) {
  const { messages } = useLocale();
  const terminalEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (lines.length > 0) {
      terminalEndRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [lines.length]);

  const fullText = useMemo(
    () => lines.map((line) => line.text).join("\n"),
    [lines],
  );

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
                {messages.lg.duration} {formatDurationMs(elapsedMs)}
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

export function LookingGlassPage() {
  const { locale, messages } = useLocale();
  const { data: info } = useNetworkInfo();
  const { data: status } = useNetworkStatus();

  const nodes = useMemo(() => info?.nodes ?? [], [info]);
  const nodeStatuses = useMemo(() => status?.nodes ?? [], [status]);

  const statusMap = useMemo(() => {
    const map = new Map<string, NodeStatus>();
    for (const item of nodeStatuses) {
      map.set(item.id, item);
    }
    return map;
  }, [nodeStatuses]);

  const nodeOrder = useMemo(() => nodes.map((n) => n.id), [nodes]);

  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [tool, setTool] = useState<LgTool>("bgp");
  const [target, setTarget] = useState("172.20.0.53");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ApiClientError | null>(null);

  // BGP route state
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeResult, setRouteResult] = useState<LgRouteResponse | null>(null);
  const [routeViewMode, setRouteViewMode] =
    useState<RouteViewMode>("structured");

  // Ping stream state
  const [pingPhase, setPingPhase] = useState<StreamPhase>("idle");
  const [pingMeta, setPingMeta] = useState<LgStreamMeta | null>(null);
  const [pingLines, setPingLines] = useState<readonly LgStreamLine[]>([]);
  const [pingDone, setPingDone] = useState<LgStreamDone | null>(null);
  const [pingElapsedMs, setPingElapsedMs] = useState(0);

  // MTR multi-node parallel state + Map <-> Table sync
  const [mtrRuns, setMtrRuns] = useState<readonly MtrNodeRunState[]>([]);
  const [activeMtrTabId, setActiveMtrTabId] = useState("");
  const [hoveredHop, setHoveredHop] = useState<HighlightedHopRef | null>(null);
  const [selectedHop, setSelectedHop] = useState<HighlightedHopRef | null>(
    null,
  );
  const [frameSeq, setFrameSeq] = useState(0);

  const sectionRef = useRef<HTMLElement | null>(null);
  const outputRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const startTimeRef = useRef<number>(0);

  const firstSingleNodeId = useMemo(() => {
    const onlineNode = nodes.find(
      (n) => statusMap.get(n.id)?.status === "online",
    );
    return onlineNode?.id ?? nodes[0]?.id ?? "";
  }, [nodes, statusMap]);

  const effectiveNodeId = useMemo(() => {
    if (tool === "mtr" && selectedNodeId === "all" && nodes.length > 1) {
      return "all";
    }
    if (selectedNodeId && nodes.some((n) => n.id === selectedNodeId)) {
      return selectedNodeId;
    }
    return firstSingleNodeId;
  }, [firstSingleNodeId, nodes, selectedNodeId, tool]);

  const anyMtrRunning = useMemo(
    () => mtrRuns.some((run) => run.phase === "running"),
    [mtrRuns],
  );

  const isRunning = routeLoading || pingPhase === "running" || anyMtrRunning;

  useEffect(() => {
    if (pingPhase !== "running" && !anyMtrRunning) {
      return;
    }
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - startTimeRef.current;
      if (pingPhase === "running") {
        setPingElapsedMs(elapsed);
      }
      if (anyMtrRunning) {
        setMtrRuns((prev) =>
          prev.map((run) =>
            run.phase === "running" ? { ...run, elapsedMs: elapsed } : run,
          ),
        );
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [anyMtrRunning, pingPhase]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Smart auto-frame: keep full results (big map + table) inside viewport without manual scrolling
  useEffect(() => {
    if (frameSeq === 0) {
      return;
    }
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const outputEl = outputRef.current;
        const sectionEl = sectionRef.current;
        if (!outputEl || !sectionEl) {
          return;
        }
        const outputRect = outputEl.getBoundingClientRect();
        const sectionRect = sectionEl.getBoundingClientRect();
        const viewportH = window.innerHeight;
        if (outputRect.bottom <= viewportH - 12 && outputRect.top >= 56) {
          return;
        }
        const reduced = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        const behavior: ScrollBehavior = reduced ? "auto" : "smooth";

        if (sectionRect.height <= viewportH - 64) {
          const targetTop = Math.max(0, window.scrollY + sectionRect.top - 64);
          window.scrollTo({ top: targetTop, behavior });
        } else {
          outputEl.scrollIntoView({ behavior, block: "start" });
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [frameSeq]);

  const stopActiveQuery = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (routeLoading) {
      setRouteLoading(false);
    }
    if (pingPhase === "running") {
      setPingPhase("stopped");
    }
    if (anyMtrRunning) {
      setMtrRuns((prev) =>
        prev.map((run) =>
          run.phase === "running" ? { ...run, phase: "stopped" } : run,
        ),
      );
    }
  }, [anyMtrRunning, pingPhase, routeLoading]);

  const updateMtrRun = useCallback(
    (
      nodeId: string,
      updater: (current: MtrNodeRunState) => MtrNodeRunState,
    ) => {
      setMtrRuns((prev) =>
        prev.map((run) => (run.nodeId === nodeId ? updater(run) : run)),
      );
    },
    [],
  );

  const handleRun = useCallback(
    async (event?: FormEvent<HTMLFormElement>) => {
      event?.preventDefault();
      const trimmedTarget = target.trim();
      if (!trimmedTarget) {
        setValidationError(messages.lg.targetRequired);
        return;
      }
      if (!effectiveNodeId) {
        return;
      }

      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      setValidationError(null);
      setApiError(null);

      if (tool === "bgp") {
        setRouteLoading(true);
        const result = await queryLgRoute(
          {
            nodeId: effectiveNodeId,
            target: trimmedTarget,
            detail: true,
          },
          controller.signal,
        );

        if (controller.signal.aborted) {
          return;
        }
        abortRef.current = null;
        setRouteLoading(false);

        if (!result.ok) {
          setApiError(result.error);
          setRouteResult(null);
          return;
        }
        setRouteResult(result.data);
        setFrameSeq((prev) => prev + 1);
        return;
      }

      startTimeRef.current = Date.now();

      if (tool === "ping") {
        setPingElapsedMs(0);
        setPingMeta(null);
        setPingLines([]);
        setPingDone(null);
        setPingPhase("running");

        await streamLgCommand({
          nodeId: effectiveNodeId,
          tool: "ping",
          target: trimmedTarget,
          signal: controller.signal,
          handlers: {
            onMeta: (meta) => {
              setPingMeta(meta);
            },
            onLine: (line) => {
              setPingLines((prev) => [...prev, line]);
            },
            onDone: (done) => {
              setPingDone(done);
              setPingElapsedMs(
                done.durationMs > 0
                  ? done.durationMs
                  : Date.now() - startTimeRef.current,
              );
              setPingPhase("completed");
              setFrameSeq((prev) => prev + 1);
            },
            onError: (err) => {
              setApiError(err);
              setPingPhase("failed");
            },
          },
        });

        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        return;
      }

      // MTR (single node or all nodes in parallel)
      const targetNodes =
        effectiveNodeId === "all"
          ? nodes
          : nodes.filter((n) => n.id === effectiveNodeId);
      if (targetNodes.length === 0) {
        return;
      }

      setHoveredHop(null);
      setSelectedHop(null);
      setActiveMtrTabId(targetNodes[0]?.id ?? "");

      const initialRuns: readonly MtrNodeRunState[] = targetNodes.map(
        (node) => ({
          nodeId: node.id,
          nodeName: node.name,
          nodeRegion: node.region,
          target: trimmedTarget,
          phase: "running",
          meta: null,
          progress: null,
          lines: [],
          result: null,
          done: null,
          error: null,
          elapsedMs: 0,
        }),
      );
      setMtrRuns(initialRuns);

      const collectedErrors: ApiClientError[] = [];
      let succeededCount = 0;

      await Promise.all(
        targetNodes.map((node) =>
          streamLgCommand({
            nodeId: node.id,
            tool: "mtr",
            target: trimmedTarget,
            signal: controller.signal,
            handlers: {
              onMeta: (meta) => {
                updateMtrRun(node.id, (curr) => ({ ...curr, meta }));
              },
              onProgress: (progress) => {
                updateMtrRun(node.id, (curr) => ({
                  ...curr,
                  progress,
                  elapsedMs: Math.max(curr.elapsedMs, progress.elapsedMs),
                }));
              },
              onLine: (line) => {
                updateMtrRun(node.id, (curr) => ({
                  ...curr,
                  lines: [...curr.lines, line],
                }));
              },
              onMtr: (mtr) => {
                succeededCount += 1;
                updateMtrRun(node.id, (curr) => ({
                  ...curr,
                  result: mtr,
                  elapsedMs:
                    mtr.durationMs > 0
                      ? mtr.durationMs
                      : Date.now() - startTimeRef.current,
                }));
                setFrameSeq((prev) => prev + 1);
              },
              onDone: (done) => {
                updateMtrRun(node.id, (curr) => ({
                  ...curr,
                  done,
                  elapsedMs:
                    done.durationMs > 0
                      ? done.durationMs
                      : Date.now() - startTimeRef.current,
                  phase: curr.phase === "failed" ? "failed" : "completed",
                }));
              },
              onError: (err) => {
                collectedErrors.push(err);
                updateMtrRun(node.id, (curr) => ({
                  ...curr,
                  error: err,
                  phase: "failed",
                }));
              },
            },
          }),
        ),
      );

      if (abortRef.current === controller) {
        abortRef.current = null;
      }

      if (
        !controller.signal.aborted &&
        succeededCount === 0 &&
        collectedErrors.length > 0
      ) {
        setApiError(collectedErrors[0]);
      } else if (!controller.signal.aborted && succeededCount > 0) {
        setFrameSeq((prev) => prev + 1);
      }
    },
    [
      effectiveNodeId,
      messages.lg.targetRequired,
      nodes,
      target,
      tool,
      updateMtrRun,
    ],
  );

  const handleClearPing = () => {
    stopActiveQuery();
    setPingMeta(null);
    setPingLines([]);
    setPingDone(null);
    setPingElapsedMs(0);
    setPingPhase("idle");
    setApiError(null);
  };

  const handleClearMtr = () => {
    stopActiveQuery();
    setMtrRuns([]);
    setActiveMtrTabId("");
    setHoveredHop(null);
    setSelectedHop(null);
    setApiError(null);
  };

  const handleSelectTool = (nextTool: LgTool) => {
    setTool(nextTool);
    setApiError(null);
    setValidationError(null);
    if (nextTool === "mtr") {
      void loadMtrRouteMap().catch((error: Error) => {
        console.error("[lg] Failed to preload MTR route map:", error);
      });
    } else if (selectedNodeId === "all") {
      setSelectedNodeId(firstSingleNodeId);
    }
  };

  const completedMtrRuns = useMemo(
    () => mtrRuns.filter((run) => run.result !== null),
    [mtrRuns],
  );

  const effectiveMtrTabId = useMemo(() => {
    if (
      activeMtrTabId &&
      completedMtrRuns.some((run) => run.nodeId === activeMtrTabId)
    ) {
      return activeMtrTabId;
    }
    return completedMtrRuns[0]?.nodeId ?? "";
  }, [activeMtrTabId, completedMtrRuns]);

  const activeMtrRun = useMemo(
    () => completedMtrRuns.find((run) => run.nodeId === effectiveMtrTabId),
    [completedMtrRuns, effectiveMtrTabId],
  );

  const mtrNodeTabs = useMemo<readonly MtrNodeTabItem[]>(
    () =>
      completedMtrRuns.map((run) => {
        const paletteIdx = Math.max(0, nodeOrder.indexOf(run.nodeId));
        const palette = getRoutePalette(paletteIdx);
        return {
          nodeId: run.nodeId,
          nodeName: run.nodeName,
          dotClass: palette.dotClass,
          hopCount: run.result?.hops.length ?? 0,
        };
      }),
    [completedMtrRuns, nodeOrder],
  );

  const activeHighlightedHop = hoveredHop ?? selectedHop;

  const handleMapSelectHop = useCallback((ref: HighlightedHopRef) => {
    setSelectedHop(ref);
    setActiveMtrTabId(ref.nodeId);
  }, []);

  const toolOptions: readonly {
    readonly id: LgTool;
    readonly label: string;
    readonly icon: "bgp" | "ping" | "mtr";
  }[] = [
    { id: "bgp", label: messages.lg.toolRoute, icon: "bgp" },
    { id: "ping", label: messages.lg.toolPing, icon: "ping" },
    { id: "mtr", label: messages.lg.toolMtr, icon: "mtr" },
  ];

  const formattedError = apiError
    ? {
        code: apiError.code,
        summary: messages.errors[apiError.code],
        detail:
          apiError.message &&
          apiError.message !== messages.errors[apiError.code]
            ? apiError.message
            : null,
      }
    : null;

  const hasVisibleOutput =
    tool === "bgp"
      ? routeLoading || routeResult !== null
      : tool === "ping"
        ? pingPhase !== "idle" || pingLines.length > 0
        : mtrRuns.length > 0;

  return (
    <section
      ref={sectionRef}
      aria-labelledby="lg-heading"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10"
    >
      <h1
        id="lg-heading"
        className="text-2xl font-semibold tracking-tight text-foreground"
      >
        {messages.lg.title}
      </h1>

      {/* Controls Card */}
      <Card className="mt-5 gap-0 py-0 shadow-2xs">
        <CardContent className="p-3.5 sm:p-4">
          <form onSubmit={handleRun} className="space-y-2.5">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              {/* Node Select */}
              <div className="space-y-1.5 lg:col-span-3">
                <span className="block text-xs font-medium text-muted-foreground">
                  {messages.lg.nodeLabel}
                </span>
                <Select
                  value={effectiveNodeId}
                  onValueChange={setSelectedNodeId}
                  disabled={nodes.length === 0 || isRunning}
                >
                  <SelectTrigger
                    className="w-full text-xs"
                    aria-label={messages.lg.nodeLabel}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {tool === "mtr" && nodes.length > 1 ? (
                      <SelectItem value="all">
                        <span className="inline-flex items-center gap-2">
                          <Globe
                            className="size-3.5 text-sky-600 dark:text-cyan-400"
                            aria-hidden="true"
                          />
                          <span className="font-medium">
                            {messages.lg.allNodesParallel}
                          </span>
                        </span>
                      </SelectItem>
                    ) : null}
                    {nodes.map((node) => {
                      const st = statusMap.get(node.id)?.status;
                      return (
                        <SelectItem key={node.id} value={node.id}>
                          <span className="inline-flex items-center gap-2">
                            <span
                              className={cn(
                                "size-1.5 rounded-full",
                                st === "online"
                                  ? "bg-emerald-500"
                                  : st === "degraded"
                                    ? "bg-amber-500"
                                    : st === "offline"
                                      ? "bg-rose-500"
                                      : "bg-zinc-400",
                              )}
                              aria-hidden="true"
                            />
                            <span>{node.name}</span>
                          </span>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>

              {/* Tool Segmented Selector */}
              <div className="space-y-1.5 lg:col-span-4">
                <span className="block text-xs font-medium text-muted-foreground">
                  {messages.lg.toolLabel}
                </span>
                <div
                  role="radiogroup"
                  aria-label={messages.lg.toolLabel}
                  className="flex h-9 w-full items-stretch rounded-md border border-border bg-muted/50 p-0.5"
                >
                  {toolOptions.map((item) => {
                    const active = tool === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={isRunning}
                        onClick={() => handleSelectTool(item.id)}
                        className={cn(
                          "inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-sm px-2 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                          item.id === "ping" && "flex-none px-3",
                          active
                            ? "bg-background text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {item.icon === "bgp" ? (
                          <Route className="size-3.5 shrink-0" aria-hidden="true" />
                        ) : item.icon === "ping" ? (
                          <Activity className="size-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <Network className="size-3.5 shrink-0" aria-hidden="true" />
                        )}
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Target Input + Action Button */}
              <div className="space-y-1.5 lg:col-span-5">
                <label
                  htmlFor="lg-target-input"
                  className="block text-xs font-medium text-muted-foreground"
                >
                  {messages.lg.targetLabel}
                </label>
                <div className="flex items-center gap-2">
                  <Input
                    id="lg-target-input"
                    value={target}
                    onChange={(event) => {
                      setTarget(event.target.value);
                      if (validationError) {
                        setValidationError(null);
                      }
                    }}
                    placeholder={messages.lg.targetPlaceholder}
                    aria-invalid={validationError !== null}
                    disabled={isRunning}
                    className="h-9 font-mono text-xs sm:text-sm"
                  />

                  {isRunning ? (
                    <Button
                      type="button"
                      variant="destructive"
                      size="default"
                      onClick={stopActiveQuery}
                      className="shrink-0"
                    >
                      <Square className="size-3.5 fill-current" aria-hidden="true" />
                      <span>{messages.lg.stop}</span>
                    </Button>
                  ) : (
                    <Button
                      type="submit"
                      size="default"
                      disabled={!effectiveNodeId}
                      className="shrink-0"
                    >
                      <Play className="size-3.5" aria-hidden="true" />
                      <span>{messages.lg.run}</span>
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* Examples & Attribution Row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted-foreground">
                  {messages.lg.examplesLabel}:
                </span>
                {TARGET_EXAMPLES.map((example) => (
                  <button
                    key={example}
                    type="button"
                    disabled={isRunning}
                    onClick={() => {
                      setTarget(example);
                      setValidationError(null);
                    }}
                    className={cn(
                      "cursor-pointer rounded border px-2 py-0.5 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                      target.trim() === example
                        ? "border-foreground/40 bg-accent text-foreground"
                        : "border-border bg-muted/40 text-muted-foreground hover:border-foreground/30 hover:text-foreground",
                    )}
                  >
                    {example}
                  </button>
                ))}
              </div>

              {tool === "mtr" ? (
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <span>{messages.lg.mtrPoweredBy}</span>
                  <a
                    href="https://github.com/Alice39s/xmtr"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-foreground/80 underline-offset-4 transition-colors hover:text-foreground hover:underline"
                  >
                    <span>xmtr</span>
                    <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                </span>
              ) : null}
            </div>

            {validationError ? (
              <p
                role="alert"
                className="flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400"
              >
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{validationError}</span>
              </p>
            ) : null}
          </form>
        </CardContent>
      </Card>

      {/* API Error Banner */}
      {formattedError ? (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="outline"
                className="border-rose-500/35 font-mono text-[10px] text-rose-700 dark:text-rose-300"
              >
                {formattedError.code}
              </Badge>
              <span className="font-medium">{formattedError.summary}</span>
            </div>
            {formattedError.detail ? (
              <p className="font-mono text-[11px] opacity-85">
                {formattedError.detail}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Output Area (rendered only when a query is running or has results) */}
      {hasVisibleOutput ? (
        <div ref={outputRef} className="mt-3 scroll-mt-[68px]">
          {tool === "bgp" ? (
            routeLoading ? (
              <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-8 text-sm text-muted-foreground">
                <span
                  className="size-2 animate-pulse rounded-full bg-emerald-500"
                  aria-hidden="true"
                />
                <span className="font-mono text-xs">
                  {messages.common.loading}...
                </span>
              </div>
            ) : routeResult ? (
              <div className="space-y-3">
                {/* Result Metadata Header */}
                <div className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-xs tabular-nums">
                    <span className="font-semibold text-foreground">
                      {routeResult.target}
                    </span>
                    {routeResult.resolvedIp &&
                    routeResult.resolvedIp !== routeResult.target ? (
                      <span className="text-muted-foreground">
                        {messages.lg.resolvedIp}:{" "}
                        <span className="text-foreground">
                          {routeResult.resolvedIp}
                        </span>
                      </span>
                    ) : null}
                    <Badge
                      variant="secondary"
                      className="font-mono text-[11px] uppercase"
                    >
                      {routeResult.family}
                    </Badge>
                    <span className="text-muted-foreground">
                      {routeResult.routes.length} {messages.lg.routesFound}
                    </span>
                    <span className="text-muted-foreground">
                      {messages.lg.queriedAt}{" "}
                      {formatTimestamp(routeResult.queriedAt, locale)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <div
                      role="group"
                      className="inline-flex rounded-md border border-border bg-muted/50 p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => setRouteViewMode("structured")}
                        className={cn(
                          "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                          routeViewMode === "structured"
                            ? "bg-background text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {messages.lg.structuredView}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRouteViewMode("raw")}
                        className={cn(
                          "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                          routeViewMode === "raw"
                            ? "bg-background text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {messages.lg.rawView}
                      </button>
                    </div>

                    {routeResult.raw ? (
                      <CopyButton
                        value={routeResult.raw}
                        ariaLabel={messages.lg.copyOutput}
                        variant="outline"
                        size="icon-sm"
                      />
                    ) : null}
                  </div>
                </div>

                {routeViewMode === "structured" ? (
                  routeResult.routes.length > 0 ? (
                    <div className="space-y-2.5">
                      {routeResult.routes.map((entry, idx) => (
                        <RouteEntryCard
                          key={`${entry.prefix}-${entry.protocol}-${idx}`}
                          entry={entry}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
                      {messages.lg.noRoutesFound}
                    </div>
                  )
                ) : (
                  <div className="terminal-surface overflow-hidden rounded-lg border border-border">
                    <pre
                      tabIndex={0}
                      className="max-h-96 overflow-auto p-4 font-mono text-xs leading-relaxed text-zinc-100"
                    >
                      <code>
                        {routeResult.raw || messages.lg.noRoutesFound}
                      </code>
                    </pre>
                  </div>
                )}
              </div>
            ) : null
          ) : tool === "ping" ? (
            <StreamTerminalPanel
              phase={pingPhase}
              meta={pingMeta}
              lines={pingLines}
              done={pingDone}
              elapsedMs={pingElapsedMs}
              onClear={handleClearPing}
            />
          ) : (
            <div className="space-y-2.5">
              {anyMtrRunning || completedMtrRuns.length === 0 ? (
                <MtrLivePanel runs={mtrRuns} nodeOrder={nodeOrder} />
              ) : null}

              {completedMtrRuns.length > 0 ? (
                <Suspense
                  fallback={<Skeleton className="h-[374px] w-full rounded-lg" />}
                >
                  <MtrRouteMap
                    runs={completedMtrRuns}
                    nodeOrder={nodeOrder}
                    highlightedHop={activeHighlightedHop}
                    onHoverHop={setHoveredHop}
                    onSelectHop={handleMapSelectHop}
                  />
                </Suspense>
              ) : null}

              {completedMtrRuns.length > 0 && activeMtrRun?.result ? (
                <MtrResultView
                  result={activeMtrRun.result}
                  progressLines={activeMtrRun.lines}
                  nodeTabs={mtrNodeTabs}
                  activeNodeId={effectiveMtrTabId}
                  onSelectNodeTab={(nextId) => {
                    setActiveMtrTabId(nextId);
                    setSelectedHop(null);
                  }}
                  highlightedTtl={
                    activeHighlightedHop?.nodeId === activeMtrRun.nodeId
                      ? activeHighlightedHop.ttl
                      : null
                  }
                  onHoverTtl={(ttl) =>
                    setHoveredHop(
                      ttl !== null
                        ? { nodeId: activeMtrRun.nodeId, ttl }
                        : null,
                    )
                  }
                  onSelectTtl={(ttl) =>
                    setSelectedHop((prev) =>
                      prev?.nodeId === activeMtrRun.nodeId && prev.ttl === ttl
                        ? null
                        : { nodeId: activeMtrRun.nodeId, ttl },
                    )
                  }
                  onClear={handleClearMtr}
                />
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
