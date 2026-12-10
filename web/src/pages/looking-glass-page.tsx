import { lazy, Suspense, useEffect, useRef } from "react";
import {
  Activity,
  AlertCircle,
  ExternalLink,
  Globe,
  Network,
  Play,
  Route,
  Square,
} from "lucide-react";
import type { LgTool } from "@/api/schemas";
import { CopyButton } from "@/components/common/copy-button";
import { MtrLivePanel } from "@/components/looking-glass/mtr-live-panel";
import { MtrResultView } from "@/components/looking-glass/mtr-result-view";
import { RouteEntryCard } from "@/components/looking-glass/route-entry-card";
import { StreamTerminalPanel } from "@/components/looking-glass/stream-terminal-panel";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLocale } from "@/context/use-locale";
import {
  TARGET_EXAMPLES,
  useLookingGlass,
} from "@/hooks/use-looking-glass";
import { formatTimestamp } from "@/lib/format";
import { cn } from "@/lib/utils";

const loadMtrRouteMap = () => import("@/components/looking-glass/mtr-route-map");
const MtrRouteMap = lazy(() =>
  loadMtrRouteMap().then((mod) => ({ default: mod.MtrRouteMap })),
);

export function LookingGlassPage() {
  const { locale, messages } = useLocale();
  const sectionRef = useRef<HTMLElement | null>(null);
  const outputRef = useRef<HTMLDivElement | null>(null);

  const {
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
  } = useLookingGlass({
    targetRequiredMessage: messages.lg.targetRequired,
  });

  // Preload the map chunk when opening or switching into MTR mode
  useEffect(() => {
    if (tool !== "mtr") {
      return;
    }
    void loadMtrRouteMap().catch((error: Error) => {
      console.error("[lg] Failed to preload MTR route map:", error);
    });
  }, [tool]);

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
                  onValueChange={handleSelectNode}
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

              {/* Tool Segmented Tabs */}
              <div className="space-y-1.5 lg:col-span-4">
                <span className="block text-xs font-medium text-muted-foreground">
                  {messages.lg.toolLabel}
                </span>
                <Tabs
                  value={tool}
                  onValueChange={(value) => {
                    if (value === "bgp" || value === "ping" || value === "mtr") {
                      handleSelectTool(value);
                    }
                  }}
                  className="gap-0"
                >
                  <TabsList
                    aria-label={messages.lg.toolLabel}
                    className="flex h-9 w-full items-stretch rounded-md border border-border bg-muted/50 p-0.5"
                  >
                    {toolOptions.map((item) => (
                      <TabsTrigger
                        key={item.id}
                        type="button"
                        value={item.id}
                        disabled={isRunning}
                        className={cn(
                          "h-full cursor-pointer rounded-sm px-2 py-0 text-xs font-medium data-[state=active]:shadow-2xs",
                          item.id === "ping" && "flex-none px-3",
                        )}
                      >
                        {item.icon === "bgp" ? (
                          <Route
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        ) : item.icon === "ping" ? (
                          <Activity
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <Network
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>{item.label}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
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
                    onChange={(event) => handleTargetChange(event.target.value)}
                    onBlur={handleTargetBlur}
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
                      <Square
                        className="size-3.5 fill-current"
                        aria-hidden="true"
                      />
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
                    onClick={() => handleSelectExample(example)}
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
              startedAtMs={pingStartedAtMs}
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
                  onSelectNodeTab={handleSelectMtrTab}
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
                    handleToggleTableHop(activeMtrRun.nodeId, ttl)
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
