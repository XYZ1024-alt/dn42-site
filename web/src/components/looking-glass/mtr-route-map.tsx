import { useEffect, useMemo, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  Globe,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import {
  REPLAY_DURATION_MS,
  buildRoutePlots,
  formatGeoLabel,
  isSameTransform,
  type ProjectedPoint,
} from "@/components/looking-glass/mtr-map-geo";
import {
  renderMtrMapFrame,
  type BaseMapCache,
} from "@/components/looking-glass/mtr-map-renderer";
import type {
  HighlightedHopRef,
  MtrNodeRunState,
} from "@/components/looking-glass/mtr-types";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/use-locale";
import { useTheme } from "@/context/use-theme";
import { useMapViewport } from "@/hooks/use-map-viewport";
import { formatLossPct, formatRttMs } from "@/lib/format";
import { cn } from "@/lib/utils";

const BASEMAP_RASTERIZE_DEBOUNCE_MS = 100;

interface MtrRouteMapProps {
  readonly runs: readonly MtrNodeRunState[];
  readonly nodeOrder: readonly string[];
  readonly highlightedHop: HighlightedHopRef | null;
  readonly onHoverHop: (ref: HighlightedHopRef | null) => void;
  readonly onSelectHop: (ref: HighlightedHopRef) => void;
}

export function MtrRouteMap({
  runs,
  nodeOrder,
  highlightedHop,
  onHoverHop,
  onSelectHop,
}: MtrRouteMapProps) {
  const { messages } = useLocale();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseMapCacheRef = useRef<BaseMapCache | null>(null);
  const projectedPointsRef = useRef<readonly ProjectedPoint[]>([]);
  const pendingRasterizeRef = useRef(false);

  const [hiddenNodes, setHiddenNodes] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHidden, setIsHidden] = useState(false);
  const [baseMapRevision, setBaseMapRevision] = useState(0);

  const [replayState, setReplayState] = useState<{
    readonly sig: string;
    readonly progress: number;
    readonly playing: boolean;
  }>({
    sig: "",
    progress: 1,
    playing: false,
  });

  const allPlots = useMemo(
    () => buildRoutePlots(runs, nodeOrder, isDark),
    [runs, nodeOrder, isDark],
  );

  const visiblePlots = useMemo(
    () => allPlots.filter((plot) => !hiddenNodes.has(plot.nodeId)),
    [allPlots, hiddenNodes],
  );

  const totalLocatedHops = useMemo(
    () => allPlots.reduce((acc, plot) => acc + plot.locatedHopCount, 0),
    [allPlots],
  );

  const maxSegCount = useMemo(
    () => visiblePlots.reduce((max, p) => Math.max(max, p.segments.length), 0),
    [visiblePlots],
  );

  const routeSignature = useMemo(
    () =>
      allPlots
        .map(
          (plot) =>
            `${plot.nodeId}:${plot.points.map((p) => `${p.ttl}@${p.lon.toFixed(2)},${p.lat.toFixed(2)}`).join("|")}`,
        )
        .join(";"),
    [allPlots],
  );

  const {
    size,
    viewport,
    hoveredCluster,
    clearHoveredCluster,
    handleZoomBy,
    handleResetView,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerLeave,
    handleDoubleClick,
  } = useMapViewport({
    containerRef,
    canvasRef,
    projectedPointsRef,
    isHidden,
    routeSignature,
    visiblePlots,
    onHoverHop,
    onSelectHop,
  });

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const isPlaying =
    replayState.sig === routeSignature
      ? replayState.playing
      : Boolean(routeSignature) && !prefersReducedMotion && maxSegCount >= 1;

  const replayProgress =
    replayState.sig === routeSignature
      ? replayState.progress
      : isPlaying
        ? 0
        : 1;

  const replayProgressRef = useRef(replayProgress);

  useEffect(() => {
    replayProgressRef.current = replayProgress;
  }, [replayProgress]);

  // Replay animation loop (state updates only inside async rAF callback)
  useEffect(() => {
    if (!isPlaying || !routeSignature) {
      return;
    }
    let rafId = 0;
    const currentProgress = replayProgressRef.current;
    const initialProgress = currentProgress >= 1 ? 0 : currentProgress;
    const startWallMs = performance.now() - initialProgress * REPLAY_DURATION_MS;

    const tick = (now: number) => {
      const next = Math.min(1, (now - startWallMs) / REPLAY_DURATION_MS);
      setReplayState({
        sig: routeSignature,
        progress: next,
        playing: next < 1,
      });
      if (next < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, routeSignature]);

  // Debounced crisp offscreen basemap re-rasterization after pan/zoom settles
  useEffect(() => {
    if (isHidden || size.width <= 0 || size.height <= 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      const cached = baseMapCacheRef.current;
      if (cached && !isSameTransform(cached.transform, viewport)) {
        pendingRasterizeRef.current = true;
        setBaseMapRevision((prev) => prev + 1);
      }
    }, BASEMAP_RASTERIZE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [isDark, isHidden, size.height, size.width, viewport]);

  // Canvas high-DPI rendering with fast affine basemap compositing + debounced rasterization
  useEffect(() => {
    if (isHidden) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const forceRasterize = pendingRasterizeRef.current;
    pendingRasterizeRef.current = false;

    const rendered = renderMtrMapFrame({
      canvas,
      size,
      viewport,
      isDark,
      visiblePlots,
      highlightedHop,
      replayProgress,
      isPlaying,
      baseCache: baseMapCacheRef.current,
      forceRasterizeBaseMap: forceRasterize,
    });

    if (rendered) {
      baseMapCacheRef.current = rendered.baseCache;
      projectedPointsRef.current = rendered.projectedPoints;
    }
  }, [
    baseMapRevision,
    highlightedHop,
    isDark,
    isHidden,
    isPlaying,
    replayProgress,
    size,
    viewport,
    visiblePlots,
  ]);

  const handleTogglePlay = () => {
    if (isPlaying) {
      setReplayState({
        sig: routeSignature,
        progress: replayProgress,
        playing: false,
      });
    } else {
      const startProgress = replayProgress >= 1 ? 0 : replayProgress;
      replayProgressRef.current = startProgress;
      setReplayState({
        sig: routeSignature,
        progress: startProgress,
        playing: true,
      });
    }
  };

  const handleReplay = () => {
    replayProgressRef.current = 0;
    setReplayState({
      sig: routeSignature,
      progress: 0,
      playing: true,
    });
  };

  const handleToggleRoute = (nodeId: string) => {
    setHiddenNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else if (allPlots.length - next.size > 1) {
        next.add(nodeId);
      }
      return next;
    });
  };

  // Tooltip anchoring (prevent right/bottom clipping, adapt height for clustered markers)
  const tooltipPos = useMemo(() => {
    if (!hoveredCluster) {
      return null;
    }
    const cardW = 248;
    const estCardH = Math.min(280, 92 + hoveredCluster.items.length * 64);
    const preferLeft = hoveredCluster.anchorX > size.width - (cardW + 20);
    const preferAbove = hoveredCluster.anchorY > size.height - (estCardH + 16);
    return {
      left: preferLeft
        ? Math.max(10, hoveredCluster.anchorX - cardW - 12)
        : Math.min(size.width - cardW - 10, hoveredCluster.anchorX + 14),
      top: preferAbove
        ? Math.max(10, hoveredCluster.anchorY - estCardH - 8)
        : Math.min(
            Math.max(10, size.height - estCardH - 10),
            hoveredCluster.anchorY + 14,
          ),
    };
  }, [hoveredCluster, size.height, size.width]);

  const hasDashedSegment = visiblePlots.some((p) =>
    p.segments.some((s) => s.dashed),
  );
  const currentReplayStep = Math.min(
    maxSegCount,
    Math.ceil(replayProgress * maxSegCount),
  );

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card shadow-2xs">
      {/* Compact Single-Row Toolbar */}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2",
          !isHidden && "border-b border-border",
        )}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Globe
              className="size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <span>{messages.lg.mapTitle}</span>
          </span>

          {/* Route toggle pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {allPlots.map((plot) => {
              const visible = !hiddenNodes.has(plot.nodeId);
              return (
                <button
                  key={plot.nodeId}
                  type="button"
                  onClick={() => handleToggleRoute(plot.nodeId)}
                  aria-pressed={visible}
                  aria-label={`${messages.lg.mapToggleRoute}: ${plot.nodeName}`}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px] transition-colors",
                    visible
                      ? plot.pillActiveClass
                      : "border-border bg-muted/40 text-muted-foreground opacity-60 hover:opacity-100",
                  )}
                >
                  <span
                    className={cn("size-1.5 rounded-full", plot.dotClass)}
                    aria-hidden="true"
                  />
                  <span>{plot.nodeName}</span>
                  <span className="opacity-75 tabular-nums">
                    ({plot.locatedHopCount}/{plot.totalHopCount})
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Replay, Zoom, Expand & Visibility Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {!isHidden && maxSegCount > 0 ? (
            <div className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 p-0.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={handleTogglePlay}
                className="h-6 px-2 text-[11px]"
              >
                {isPlaying ? (
                  <Pause className="size-3" aria-hidden="true" />
                ) : (
                  <Play className="size-3" aria-hidden="true" />
                )}
                <span>
                  {isPlaying ? messages.lg.mapPause : messages.lg.mapPlay}
                </span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={handleReplay}
                aria-label={messages.lg.mapReplay}
                title={messages.lg.mapReplay}
              >
                <RotateCw className="size-3" aria-hidden="true" />
              </Button>
              <span className="px-1 font-mono text-[10px] text-muted-foreground tabular-nums">
                {currentReplayStep}/{maxSegCount}
              </span>
            </div>
          ) : null}

          {!isHidden ? (
            <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => handleZoomBy(1.35)}
                aria-label={messages.lg.mapZoomIn}
                title={messages.lg.mapZoomIn}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => handleZoomBy(1 / 1.35)}
                aria-label={messages.lg.mapZoomOut}
                title={messages.lg.mapZoomOut}
              >
                <Minus className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={handleResetView}
                aria-label={messages.lg.mapResetView}
                title={messages.lg.mapResetView}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
              </Button>
            </div>
          ) : null}

          <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
            {!isHidden ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setIsExpanded((prev) => !prev)}
                aria-pressed={isExpanded}
                aria-label={
                  isExpanded ? messages.lg.mapCollapse : messages.lg.mapExpand
                }
                title={
                  isExpanded ? messages.lg.mapCollapse : messages.lg.mapExpand
                }
              >
                {isExpanded ? (
                  <Minimize2 className="size-3" aria-hidden="true" />
                ) : (
                  <Maximize2 className="size-3" aria-hidden="true" />
                )}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                setIsHidden((prev) => !prev);
                clearHoveredCluster();
              }}
              aria-pressed={isHidden}
              aria-label={isHidden ? messages.lg.mapShow : messages.lg.mapHide}
              title={isHidden ? messages.lg.mapShow : messages.lg.mapHide}
            >
              {isHidden ? (
                <Eye className="size-3.5" aria-hidden="true" />
              ) : (
                <EyeOff className="size-3.5" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* Interactive HTML5 Canvas Viewport with Subtle Corner Legend Overlays */}
      {!isHidden ? (
        <div
          ref={containerRef}
          className={cn(
            "relative w-full select-none overflow-hidden",
            isExpanded ? "h-[340px] sm:h-[430px]" : "h-[240px] sm:h-[330px]",
          )}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={handlePointerLeave}
            onDoubleClick={handleDoubleClick}
            className={cn(
              "block h-full w-full touch-none",
              hoveredCluster
                ? "cursor-pointer"
                : "cursor-grab active:cursor-grabbing",
            )}
            aria-label={messages.lg.mapTitle}
          />

          {/* Line Legend Overlay (shown only when dashed skipped-hop segments are present) */}
          {hasDashedSegment ? (
            <div className="pointer-events-none absolute bottom-2 left-2.5 font-mono text-[10px]">
              <div className="inline-flex items-center gap-3 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-muted-foreground backdrop-blur-xs">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="inline-block h-0.5 w-4 rounded-full bg-sky-500 dark:bg-cyan-400"
                    aria-hidden="true"
                  />
                  <span>{messages.lg.mapLegendDirect}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="inline-block h-0.5 w-4 border-t-2 border-dashed border-sky-500/80 dark:border-cyan-400/80"
                    aria-hidden="true"
                  />
                  <span>{messages.lg.mapLegendSkipped}</span>
                </span>
              </div>
            </div>
          ) : null}

          {totalLocatedHops === 0 ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/40 px-4 text-center backdrop-blur-[1px]">
              <span className="rounded-md border border-border bg-card/90 px-3 py-1.5 font-mono text-xs text-muted-foreground shadow-xs">
                {messages.lg.mapNoGeoData}
              </span>
            </div>
          ) : null}

          {/* Hover Floating Tooltip (aggregates overlapping markers from multiple routes) */}
          {hoveredCluster && tooltipPos ? (
            <div
              style={{ left: tooltipPos.left, top: tooltipPos.top }}
              className="pointer-events-none absolute z-10 w-62 rounded-lg border border-border bg-popover/95 p-2.5 text-xs text-popover-foreground shadow-md backdrop-blur-sm"
            >
              <div className="font-medium text-foreground">
                {formatGeoLabel(hoveredCluster.items[0].point.geo)}
              </div>

              <div className="mt-1.5 divide-y divide-border/70">
                {hoveredCluster.items.slice(0, 3).map(({ point }) => (
                  <div
                    key={point.id}
                    className="space-y-1 py-1.5 first:pt-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold">
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: point.color }}
                          aria-hidden="true"
                        />
                        <span>
                          {point.kind === "origin"
                            ? messages.lg.mapOrigin
                            : `${messages.lg.mapHopPrefix} #${point.ttl}`}
                        </span>
                      </span>
                      <span className="truncate font-mono text-[10px] text-muted-foreground">
                        {point.nodeName}
                      </span>
                    </div>

                    {point.host ? (
                      <div className="space-y-0.5 font-mono text-[11px]">
                        <div className="truncate text-foreground">
                          {point.host.hostname ?? point.host.ip}
                        </div>
                        {point.host.hostname ? (
                          <div className="truncate text-[10px] text-muted-foreground tabular-nums">
                            {point.host.ip}
                          </div>
                        ) : null}
                        {point.host.asn !== undefined && point.host.asn > 0 ? (
                          <div className="truncate text-[10px] text-muted-foreground tabular-nums">
                            AS{point.host.asn}
                            {point.host.asnOrg ? ` · ${point.host.asnOrg}` : ""}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {point.hop ? (
                      <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                        <span className="text-foreground">
                          {messages.lg.mtrColAvg}{" "}
                          {formatRttMs(point.hop.avgMs)}
                        </span>
                        <span
                          className={cn(
                            "font-medium",
                            point.hop.lossPct >= 50
                              ? "text-rose-600 dark:text-rose-400"
                              : point.hop.lossPct > 0
                                ? "text-amber-600 dark:text-amber-400"
                                : "text-emerald-600 dark:text-emerald-400",
                          )}
                        >
                          {formatLossPct(point.hop.lossPct)}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
