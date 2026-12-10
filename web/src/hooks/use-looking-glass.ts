import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useSearchParams } from "wouter";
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
} from "@/api/schemas";
import type { MtrNodeTabItem } from "@/components/looking-glass/mtr-result-view";
import {
  getRoutePalette,
  type HighlightedHopRef,
  type MtrNodeRunState,
  type StreamPhase,
} from "@/components/looking-glass/mtr-types";

export type RouteViewMode = "structured" | "raw";

const DEFAULT_TOOL: LgTool = "bgp";
const DEFAULT_TARGET = "172.20.0.53";
const TARGET_URL_SYNC_DEBOUNCE_MS = 250;

export const TARGET_EXAMPLES: readonly string[] = [
  "172.20.0.53",
  "fd42:d42:d42:54::1",
  "wiki.dn42",
];

function parseLgTool(raw: string | null): LgTool {
  if (raw === "bgp" || raw === "ping" || raw === "mtr") {
    return raw;
  }
  return DEFAULT_TOOL;
}

function normalizeTargetForUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === DEFAULT_TARGET) {
    return null;
  }
  return trimmed;
}

interface UseLookingGlassOptions {
  readonly targetRequiredMessage: string;
}

export function useLookingGlass({
  targetRequiredMessage,
}: UseLookingGlassOptions) {
  const { data: info } = useNetworkInfo();
  const { data: status } = useNetworkStatus();
  const [searchParams, setSearchParams] = useSearchParams();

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

  const selectedNodeId = searchParams.get("node") ?? "";
  const tool = parseLgTool(searchParams.get("tool"));
  const urlTargetParam = searchParams.get("target");

  const [targetDraft, setTargetDraft] = useState<{
    readonly sourceUrl: string | null;
    readonly value: string;
  } | null>(null);

  const target =
    targetDraft !== null && targetDraft.sourceUrl === urlTargetParam
      ? targetDraft.value
      : (urlTargetParam ?? DEFAULT_TARGET);

  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ApiClientError | null>(null);

  // BGP route state
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeResult, setRouteResult] = useState<LgRouteResponse | null>(null);
  const [routeViewMode, setRouteViewMode] =
    useState<RouteViewMode>("structured");

  // Ping stream state (live ticking is isolated inside StreamTerminalPanel)
  const [pingPhase, setPingPhase] = useState<StreamPhase>("idle");
  const [pingMeta, setPingMeta] = useState<LgStreamMeta | null>(null);
  const [pingLines, setPingLines] = useState<readonly LgStreamLine[]>([]);
  const [pingDone, setPingDone] = useState<LgStreamDone | null>(null);
  const [pingStartedAtMs, setPingStartedAtMs] = useState<number | null>(null);
  const [pingElapsedMs, setPingElapsedMs] = useState(0);

  // MTR multi-node parallel state + Map <-> Table sync
  const [mtrRuns, setMtrRuns] = useState<readonly MtrNodeRunState[]>([]);
  const [activeMtrTabId, setActiveMtrTabId] = useState("");
  const [hoveredHop, setHoveredHop] = useState<HighlightedHopRef | null>(null);
  const [selectedHop, setSelectedHop] = useState<HighlightedHopRef | null>(
    null,
  );
  const [frameSeq, setFrameSeq] = useState(0);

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

  const updateUrlParams = useCallback(
    (mutate: (next: URLSearchParams) => void) => {
      const next = new URLSearchParams(searchParams);
      mutate(next);
      if (next.toString() === searchParams.toString()) {
        return;
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const syncTargetToUrl = useCallback(
    (rawValue: string, clearDraft: boolean) => {
      const nextUrlTarget = normalizeTargetForUrl(rawValue);
      if (clearDraft) {
        setTargetDraft(null);
      } else if (nextUrlTarget !== urlTargetParam) {
        setTargetDraft({ sourceUrl: nextUrlTarget, value: rawValue });
      }
      updateUrlParams((next) => {
        if (nextUrlTarget === null) {
          next.delete("target");
        } else {
          next.set("target", nextUrlTarget);
        }
      });
    },
    [updateUrlParams, urlTargetParam],
  );

  // Debounce free-text target edits before syncing to URL query string
  useEffect(() => {
    if (targetDraft === null || targetDraft.sourceUrl !== urlTargetParam) {
      return;
    }
    const nextUrlTarget = normalizeTargetForUrl(targetDraft.value);
    if (nextUrlTarget === urlTargetParam) {
      return;
    }
    const timer = window.setTimeout(() => {
      syncTargetToUrl(targetDraft.value, false);
    }, TARGET_URL_SYNC_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [syncTargetToUrl, targetDraft, urlTargetParam]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const stopActiveQuery = useCallback(() => {
    const now = Date.now();
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (routeLoading) {
      setRouteLoading(false);
    }
    if (pingPhase === "running") {
      setPingElapsedMs(
        startTimeRef.current > 0 ? Math.max(0, now - startTimeRef.current) : 0,
      );
      setPingPhase("stopped");
    }
    if (anyMtrRunning) {
      setMtrRuns((prev) =>
        prev.map((run) =>
          run.phase === "running"
            ? {
                ...run,
                phase: "stopped",
                elapsedMs: Math.max(run.elapsedMs, now - run.startedAtMs),
              }
            : run,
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

  const handleSelectNode = useCallback(
    (nextNodeId: string) => {
      updateUrlParams((next) => {
        if (!nextNodeId || (nextNodeId === "all" && tool !== "mtr")) {
          next.delete("node");
        } else {
          next.set("node", nextNodeId);
        }
      });
    },
    [tool, updateUrlParams],
  );

  const handleSelectTool = useCallback(
    (nextTool: LgTool) => {
      if (isRunning) {
        return;
      }
      setApiError(null);
      setValidationError(null);
      updateUrlParams((next) => {
        if (nextTool === DEFAULT_TOOL) {
          next.delete("tool");
        } else {
          next.set("tool", nextTool);
        }
        if (nextTool !== "mtr" && next.get("node") === "all") {
          next.delete("node");
        }
      });
    },
    [isRunning, updateUrlParams],
  );

  const handleTargetChange = useCallback(
    (nextValue: string) => {
      setTargetDraft({
        sourceUrl: urlTargetParam,
        value: nextValue,
      });
      if (validationError) {
        setValidationError(null);
      }
    },
    [urlTargetParam, validationError],
  );

  const handleTargetBlur = useCallback(() => {
    if (targetDraft !== null && targetDraft.sourceUrl === urlTargetParam) {
      syncTargetToUrl(targetDraft.value, false);
    }
  }, [syncTargetToUrl, targetDraft, urlTargetParam]);

  const handleSelectExample = useCallback(
    (example: string) => {
      syncTargetToUrl(example, true);
      setValidationError(null);
    },
    [syncTargetToUrl],
  );

  const handleRun = useCallback(
    async (event?: FormEvent<HTMLFormElement>) => {
      event?.preventDefault();
      const trimmedTarget = target.trim();
      if (!trimmedTarget) {
        setValidationError(targetRequiredMessage);
        return;
      }
      if (!effectiveNodeId) {
        return;
      }

      setTargetDraft(null);
      const nextUrlTarget = normalizeTargetForUrl(trimmedTarget);
      updateUrlParams((next) => {
        if (nextUrlTarget === null) {
          next.delete("target");
        } else {
          next.set("target", nextUrlTarget);
        }
        if (tool !== "mtr" && next.get("node") === "all") {
          next.delete("node");
        }
      });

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

      const startedAt = Date.now();
      startTimeRef.current = startedAt;

      if (tool === "ping") {
        setPingStartedAtMs(startedAt);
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
                  : Math.max(0, Date.now() - startedAt),
              );
              setPingPhase("completed");
              setFrameSeq((prev) => prev + 1);
            },
            onError: (err) => {
              setApiError(err);
              setPingElapsedMs(Math.max(0, Date.now() - startedAt));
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
          startedAtMs: startedAt,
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
                      : Math.max(curr.elapsedMs, Date.now() - curr.startedAtMs),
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
                      : Math.max(curr.elapsedMs, Date.now() - curr.startedAtMs),
                  phase: curr.phase === "failed" ? "failed" : "completed",
                }));
              },
              onError: (err) => {
                collectedErrors.push(err);
                updateMtrRun(node.id, (curr) => ({
                  ...curr,
                  error: err,
                  elapsedMs: Math.max(
                    curr.elapsedMs,
                    Date.now() - curr.startedAtMs,
                  ),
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
      nodes,
      target,
      targetRequiredMessage,
      tool,
      updateMtrRun,
      updateUrlParams,
    ],
  );

  const handleClearPing = useCallback(() => {
    stopActiveQuery();
    setPingMeta(null);
    setPingLines([]);
    setPingDone(null);
    setPingStartedAtMs(null);
    setPingElapsedMs(0);
    setPingPhase("idle");
    setApiError(null);
  }, [stopActiveQuery]);

  const handleClearMtr = useCallback(() => {
    stopActiveQuery();
    setMtrRuns([]);
    setActiveMtrTabId("");
    setHoveredHop(null);
    setSelectedHop(null);
    setApiError(null);
  }, [stopActiveQuery]);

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

  const handleSelectMtrTab = useCallback((nextId: string) => {
    setActiveMtrTabId(nextId);
    setSelectedHop(null);
  }, []);

  const handleToggleTableHop = useCallback(
    (nodeId: string, ttl: number) => {
      setSelectedHop((prev) =>
        prev?.nodeId === nodeId && prev.ttl === ttl ? null : { nodeId, ttl },
      );
    },
    [],
  );

  const hasVisibleOutput =
    tool === "bgp"
      ? routeLoading || routeResult !== null
      : tool === "ping"
        ? pingPhase !== "idle" || pingLines.length > 0
        : mtrRuns.length > 0;

  return {
    nodes,
    statusMap,
    nodeOrder,
    tool,
    target,
    effectiveNodeId,
    validationError,
    apiError,
    isRunning,
    hasVisibleOutput,
    frameSeq,
    routeLoading,
    routeResult,
    routeViewMode,
    setRouteViewMode,
    pingPhase,
    pingMeta,
    pingLines,
    pingDone,
    pingStartedAtMs,
    pingElapsedMs,
    mtrRuns,
    anyMtrRunning,
    completedMtrRuns,
    effectiveMtrTabId,
    activeMtrRun,
    mtrNodeTabs,
    activeHighlightedHop,
    setHoveredHop,
    handleSelectNode,
    handleSelectTool,
    handleTargetChange,
    handleTargetBlur,
    handleSelectExample,
    handleRun,
    stopActiveQuery,
    handleClearPing,
    handleClearMtr,
    handleMapSelectHop,
    handleSelectMtrTab,
    handleToggleTableHop,
  };
}
