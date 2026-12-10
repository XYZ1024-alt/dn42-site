import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  geoGraticule10,
  geoInterpolate,
  geoNaturalEarth1,
  geoPath,
} from "d3-geo";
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
import { feature, mesh } from "topojson-client";
import worldTopology from "world-atlas/countries-50m.json";
import type { GeoPoint, MtrHop, MtrHost } from "@/api/schemas";
import {
  getRoutePalette,
  type HighlightedHopRef,
  type MtrNodeRunState,
} from "@/components/looking-glass/mtr-types";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/use-locale";
import { useTheme } from "@/context/use-theme";
import { formatLossPct, formatRttMs } from "@/lib/format";
import { cn } from "@/lib/utils";

const LAND_GEO = feature(worldTopology, worldTopology.objects.land);
const BORDERS_GEO = mesh(
  worldTopology,
  worldTopology.objects.countries,
  (a, b) => a !== b,
);
const GRATICULE_GEO = geoGraticule10();

const MIN_ZOOM = 1;
const MAX_ZOOM = 12;
const REPLAY_DURATION_MS = 2_400;
const ARC_SAMPLE_STEPS = 48;
const SAME_COORD_THRESHOLD_DEG = 0.08;

interface MapPoint {
  readonly id: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly kind: "origin" | "hop" | "destination";
  readonly isOrigin?: boolean;
  readonly ttl: number;
  readonly lon: number;
  readonly lat: number;
  readonly geo: GeoPoint;
  readonly hop?: MtrHop;
  readonly host?: MtrHost;
  readonly color: string;
}

interface MapSegment {
  readonly from: MapPoint;
  readonly to: MapPoint;
  readonly dashed: boolean;
  readonly skippedHops: number;
  readonly samples: readonly (readonly [number, number])[];
}

interface RoutePlot {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly color: string;
  readonly dotClass: string;
  readonly pillActiveClass: string;
  readonly reached: boolean;
  readonly points: readonly MapPoint[];
  readonly segments: readonly MapSegment[];
  readonly locatedHopCount: number;
  readonly totalHopCount: number;
}

interface ProjectedPoint {
  readonly point: MapPoint;
  readonly x: number;
  readonly y: number;
}

interface HoveredCluster {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly items: readonly ProjectedPoint[];
}

interface ViewportTransform {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

interface LabelBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface BaseMapCache {
  readonly canvas: HTMLCanvasElement;
  readonly key: string;
}

interface MtrRouteMapProps {
  readonly runs: readonly MtrNodeRunState[];
  readonly nodeOrder: readonly string[];
  readonly highlightedHop: HighlightedHopRef | null;
  readonly onHoverHop: (ref: HighlightedHopRef | null) => void;
  readonly onSelectHop: (ref: HighlightedHopRef) => void;
}

function isValidGeoPoint(geo: GeoPoint | undefined): geo is GeoPoint {
  if (!geo) {
    return false;
  }
  if (!Number.isFinite(geo.latitude) || !Number.isFinite(geo.longitude)) {
    return false;
  }
  if (Math.abs(geo.latitude) < 1e-6 && Math.abs(geo.longitude) < 1e-6) {
    return false;
  }
  return (
    geo.latitude >= -90 &&
    geo.latitude <= 90 &&
    geo.longitude >= -180 &&
    geo.longitude <= 180
  );
}

function isSameCoord(
  aLon: number,
  aLat: number,
  bLon: number,
  bLat: number,
): boolean {
  return Math.hypot(aLon - bLon, aLat - bLat) < SAME_COORD_THRESHOLD_DEG;
}

function formatGeoLabel(geo: GeoPoint): string {
  if (geo.city && geo.countryCode) {
    return `${geo.city}, ${geo.countryCode}`;
  }
  if (geo.city && geo.country) {
    return `${geo.city}, ${geo.country}`;
  }
  if (geo.country && geo.countryCode && geo.country !== geo.countryCode) {
    return `${geo.country} (${geo.countryCode})`;
  }
  return geo.city ?? geo.country ?? geo.countryCode ?? "";
}

function sampleGreatCircle(
  from: readonly [number, number],
  to: readonly [number, number],
): readonly (readonly [number, number])[] {
  const distDeg = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (distDeg < 0.05) {
    return [from, to];
  }
  const interp = geoInterpolate([from[0], from[1]], [to[0], to[1]]);
  const samples: (readonly [number, number])[] = [];
  for (let i = 0; i <= ARC_SAMPLE_STEPS; i += 1) {
    const pt = interp(i / ARC_SAMPLE_STEPS);
    samples.push([pt[0], pt[1]]);
  }
  return samples;
}

function buildRoutePlots(
  runs: readonly MtrNodeRunState[],
  nodeOrder: readonly string[],
  isDark: boolean,
): readonly RoutePlot[] {
  const plots: RoutePlot[] = [];

  for (const run of runs) {
    const result = run.result;
    if (!result) {
      continue;
    }

    const paletteIndex = Math.max(0, nodeOrder.indexOf(run.nodeId));
    const palette = getRoutePalette(paletteIndex);
    const color = isDark ? palette.darkHex : palette.lightHex;

    const locatedHops: {
      readonly hop: MtrHop;
      readonly host: MtrHost;
      readonly geo: GeoPoint;
    }[] = [];

    for (const hop of result.hops) {
      const locatedHost = hop.hosts.find((host) => isValidGeoPoint(host.geo));
      if (locatedHost && isValidGeoPoint(locatedHost.geo)) {
        locatedHops.push({
          hop,
          host: locatedHost,
          geo: locatedHost.geo,
        });
      }
    }

    const points: MapPoint[] = [];
    const segments: MapSegment[] = [];
    let prevLocatedTtl = -1;

    const firstHop = locatedHops[0];
    const originCoincidesWithFirstHop =
      isValidGeoPoint(result.origin) &&
      firstHop !== undefined &&
      firstHop.hop.ttl === 1 &&
      isSameCoord(
        result.origin.longitude,
        result.origin.latitude,
        firstHop.geo.longitude,
        firstHop.geo.latitude,
      );

    if (isValidGeoPoint(result.origin) && !originCoincidesWithFirstHop) {
      points.push({
        id: `${run.nodeId}-origin`,
        nodeId: run.nodeId,
        nodeName: run.nodeName,
        kind: "origin",
        isOrigin: true,
        ttl: 0,
        lon: result.origin.longitude,
        lat: result.origin.latitude,
        geo: result.origin,
        color,
      });
      prevLocatedTtl = 0;
    }

    locatedHops.forEach((entry, index) => {
      const isFinalReached =
        index === locatedHops.length - 1 && result.reached;
      const isMergedOrigin = index === 0 && originCoincidesWithFirstHop;
      const point: MapPoint = {
        id: `${run.nodeId}-hop-${entry.hop.ttl}`,
        nodeId: run.nodeId,
        nodeName: run.nodeName,
        kind: isFinalReached ? "destination" : "hop",
        isOrigin: isMergedOrigin,
        ttl: entry.hop.ttl,
        lon: entry.geo.longitude,
        lat: entry.geo.latitude,
        geo: entry.geo,
        hop: entry.hop,
        host: entry.host,
        color,
      };

      const prevPoint = points[points.length - 1];
      if (
        prevPoint &&
        !isSameCoord(prevPoint.lon, prevPoint.lat, point.lon, point.lat)
      ) {
        const skippedHops =
          prevLocatedTtl >= 0
            ? Math.max(0, entry.hop.ttl - prevLocatedTtl - 1)
            : 0;
        segments.push({
          from: prevPoint,
          to: point,
          dashed: skippedHops > 0,
          skippedHops,
          samples: sampleGreatCircle(
            [prevPoint.lon, prevPoint.lat],
            [point.lon, point.lat],
          ),
        });
      }

      points.push(point);
      prevLocatedTtl = entry.hop.ttl;
    });

    plots.push({
      nodeId: run.nodeId,
      nodeName: run.nodeName,
      color,
      dotClass: palette.dotClass,
      pillActiveClass: palette.pillActiveClass,
      reached: result.reached,
      points,
      segments,
      locatedHopCount: locatedHops.length,
      totalHopCount: result.hops.length,
    });
  }

  return plots;
}

function createBaseProjection(width: number, height: number) {
  return geoNaturalEarth1().fitExtent(
    [
      [18, 16],
      [width - 18, height - 16],
    ],
    { type: "Sphere" },
  );
}

function computeAutoFitViewport(
  plots: readonly RoutePlot[],
  width: number,
  height: number,
): ViewportTransform {
  if (width <= 0 || height <= 0) {
    return { zoom: 1, panX: 0, panY: 0 };
  }

  const baseProjection = createBaseProjection(width, height);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (const plot of plots) {
    for (const pt of plot.points) {
      const projected = baseProjection([pt.lon, pt.lat]);
      if (!projected) {
        continue;
      }
      minX = Math.min(minX, projected[0]);
      maxX = Math.max(maxX, projected[0]);
      minY = Math.min(minY, projected[1]);
      maxY = Math.max(maxY, projected[1]);
      count += 1;
    }
  }

  if (count === 0) {
    return { zoom: 1, panX: 0, panY: 0 };
  }

  const spanX = Math.max(maxX - minX, 90);
  const spanY = Math.max(maxY - minY, 60);
  const fitZoom = Math.min((width * 0.74) / spanX, (height * 0.7) / spanY);
  const zoom = Math.min(3.8, Math.max(1.05, fitZoom));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const panX = (width / 2 - centerX) * zoom;
  const panY = (height / 2 - centerY) * zoom;

  return clampViewport({ zoom, panX, panY }, width, height);
}

function clampViewport(
  next: ViewportTransform,
  width: number,
  height: number,
): ViewportTransform {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next.zoom));
  const maxPanX = Math.max(width * 0.55 * (zoom - 1) + width * 0.12, width * 0.15);
  const maxPanY = Math.max(height * 0.55 * (zoom - 1) + height * 0.12, height * 0.15);
  return {
    zoom,
    panX: Math.min(maxPanX, Math.max(-maxPanX, next.panX)),
    panY: Math.min(maxPanY, Math.max(-maxPanY, next.panY)),
  };
}

function boxesOverlap(a: LabelBox, b: LabelBox, margin: number): boolean {
  return !(
    a.x + a.w + margin < b.x ||
    b.x + b.w + margin < a.x ||
    a.y + a.h + margin < b.y ||
    b.y + b.h + margin < a.y
  );
}

function boxHitsPoint(box: LabelBox, px: number, py: number, pad: number): boolean {
  return (
    px >= box.x - pad &&
    px <= box.x + box.w + pad &&
    py >= box.y - pad &&
    py <= box.y + box.h + pad
  );
}

function drawArcPolyline(
  ctx: CanvasRenderingContext2D,
  projectedPoints: readonly (readonly [number, number])[],
  jumpThresholdPx: number,
): void {
  if (projectedPoints.length < 2) {
    return;
  }
  ctx.beginPath();
  let prev = projectedPoints[0];
  ctx.moveTo(prev[0], prev[1]);
  for (let i = 1; i < projectedPoints.length; i += 1) {
    const curr = projectedPoints[i];
    if (Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) > jumpThresholdPx) {
      ctx.moveTo(curr[0], curr[1]);
    } else {
      ctx.lineTo(curr[0], curr[1]);
    }
    prev = curr;
  }
  ctx.stroke();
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

  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    origPanX: 0,
    origPanY: 0,
  });

  const touchPointsRef = useRef<Map<number, { x: number; y: number }>>(
    new Map(),
  );
  const pinchStateRef = useRef<{
    active: boolean;
    startDist: number;
    startMidX: number;
    startMidY: number;
    origTransform: ViewportTransform;
  }>({
    active: false,
    startDist: 0,
    startMidX: 0,
    startMidY: 0,
    origTransform: { zoom: 1, panX: 0, panY: 0 },
  });

  const [size, setSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>({
    width: 0,
    height: 0,
  });
  const [hiddenNodes, setHiddenNodes] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [userViewport, setUserViewport] = useState<{
    readonly sig: string;
    readonly transform: ViewportTransform;
  } | null>(null);
  const [hoveredCluster, setHoveredCluster] = useState<HoveredCluster | null>(
    null,
  );
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHidden, setIsHidden] = useState(false);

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

  const autoFitViewport = useMemo(
    () => computeAutoFitViewport(visiblePlots, size.width, size.height),
    [visiblePlots, size.height, size.width],
  );

  const viewport: ViewportTransform =
    userViewport !== null && userViewport.sig === routeSignature
      ? userViewport.transform
      : autoFitViewport;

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
  const viewportContextRef = useRef({
    size,
    routeSignature,
    autoFitViewport,
    viewport,
  });

  useEffect(() => {
    replayProgressRef.current = replayProgress;
  }, [replayProgress]);

  useEffect(() => {
    viewportContextRef.current = {
      size,
      routeSignature,
      autoFitViewport,
      viewport,
    };
  }, [autoFitViewport, routeSignature, size, viewport]);

  // Measure container via ResizeObserver (re-bind when map toggles visibility)
  useEffect(() => {
    if (isHidden) {
      return;
    }
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextWidth = Math.round(rect.width);
      const nextHeight = Math.round(rect.height);
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isHidden]);

  // Non-passive native wheel listener so preventDefault works without console errors or page scroll leak
  useEffect(() => {
    if (isHidden) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const onWheel = (event: WheelEvent) => {
      const {
        size: curSize,
        routeSignature: curSig,
        autoFitViewport: curAutoFit,
      } = viewportContextRef.current;
      if (curSize.width <= 0 || curSize.height <= 0) {
        return;
      }

      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.22 : 1 / 1.22;

      setUserViewport((prevEntry) => {
        const base =
          prevEntry !== null && prevEntry.sig === curSig
            ? prevEntry.transform
            : curAutoFit;
        const nextZoom = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, base.zoom * factor),
        );
        const scaleRatio = nextZoom / base.zoom;
        const cx = mx - curSize.width / 2;
        const cy = my - curSize.height / 2;
        return {
          sig: curSig,
          transform: clampViewport(
            {
              zoom: nextZoom,
              panX: cx - (cx - base.panX) * scaleRatio,
              panY: cy - (cy - base.panY) * scaleRatio,
            },
            curSize.width,
            curSize.height,
          ),
        };
      });
    };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", onWheel);
    };
  }, [isHidden]);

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

  // Canvas high-DPI rendering with offscreen base-map caching
  useEffect(() => {
    if (isHidden) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || size.width <= 0 || size.height <= 0) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelW = Math.round(size.width * dpr);
    const pixelH = Math.round(size.height * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    const { width, height } = size;
    const { zoom, panX, panY } = viewport;

    const palette = isDark
      ? {
          ocean: "#0c1017",
          graticule: "rgba(148, 163, 184, 0.08)",
          landFill: "#171d28",
          landStroke: "#2b3547",
          borders: "rgba(148, 163, 184, 0.12)",
          labelBg: "rgba(12, 16, 23, 0.86)",
          labelBorder: "rgba(148, 163, 184, 0.22)",
          labelText: "#e2e8f0",
          markerCore: "#0c1017",
          highlightRing: "#ffffff",
        }
      : {
          ocean: "#f3f6fa",
          graticule: "rgba(15, 23, 42, 0.06)",
          landFill: "#e4eaf2",
          landStroke: "#c0cddf",
          borders: "rgba(15, 23, 42, 0.1)",
          labelBg: "rgba(255, 255, 255, 0.9)",
          labelBorder: "rgba(15, 23, 42, 0.12)",
          labelText: "#0f172a",
          markerCore: "#ffffff",
          highlightRing: "#0f172a",
        };

    const baseProjection = createBaseProjection(width, height);

    // Cache static 50m world basemap in an offscreen canvas so 60fps replay & hover stay instant
    const baseKey = `${pixelW}x${pixelH}|${dpr}|${zoom.toFixed(4)}|${panX.toFixed(1)}|${panY.toFixed(1)}|${isDark ? "d" : "l"}`;
    let baseCache = baseMapCacheRef.current;
    if (!baseCache || baseCache.key !== baseKey) {
      const offscreen = baseCache?.canvas ?? document.createElement("canvas");
      if (offscreen.width !== pixelW || offscreen.height !== pixelH) {
        offscreen.width = pixelW;
        offscreen.height = pixelH;
      }
      const offCtx = offscreen.getContext("2d");
      if (offCtx) {
        offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        offCtx.fillStyle = palette.ocean;
        offCtx.fillRect(0, 0, width, height);

        offCtx.save();
        offCtx.translate(width / 2 + panX, height / 2 + panY);
        offCtx.scale(zoom, zoom);
        offCtx.translate(-width / 2, -height / 2);

        const pathGen = geoPath(baseProjection, offCtx);

        offCtx.beginPath();
        pathGen(GRATICULE_GEO);
        offCtx.strokeStyle = palette.graticule;
        offCtx.lineWidth = 0.7 / zoom;
        offCtx.stroke();

        offCtx.beginPath();
        pathGen(LAND_GEO);
        offCtx.fillStyle = palette.landFill;
        offCtx.fill();
        offCtx.strokeStyle = palette.landStroke;
        offCtx.lineWidth = 0.85 / zoom;
        offCtx.stroke();

        offCtx.beginPath();
        pathGen(BORDERS_GEO);
        offCtx.strokeStyle = palette.borders;
        offCtx.lineWidth = 0.6 / zoom;
        offCtx.stroke();

        offCtx.restore();
      }
      baseCache = { canvas: offscreen, key: baseKey };
      baseMapCacheRef.current = baseCache;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(baseCache.canvas, 0, 0, width, height);

    const toScreen = (
      lon: number,
      lat: number,
    ): readonly [number, number] | null => {
      const pt = baseProjection([lon, lat]);
      if (!pt) {
        return null;
      }
      return [
        (pt[0] - width / 2) * zoom + width / 2 + panX,
        (pt[1] - height / 2) * zoom + height / 2 + panY,
      ];
    };

    // Draw geodesic route arcs in crisp screen space
    const jumpThresholdPx = width * 0.42 * zoom;
    const allProjected: ProjectedPoint[] = [];

    for (const plot of visiblePlots) {
      const totalSegs = plot.segments.length;
      const segProgressFloat = totalSegs > 0 ? replayProgress * totalSegs : 1;

      plot.segments.forEach((seg, segIdx) => {
        if (segIdx > segProgressFloat) {
          return;
        }
        const segFraction =
          segIdx < Math.floor(segProgressFloat)
            ? 1
            : Math.min(1, segProgressFloat - segIdx);

        const maxSampleIdx = Math.max(
          1,
          Math.floor(segFraction * (seg.samples.length - 1)),
        );
        const partialScreenPts: (readonly [number, number])[] = [];
        for (let i = 0; i <= maxSampleIdx; i += 1) {
          const sample = seg.samples[i];
          const sp = toScreen(sample[0], sample[1]);
          if (sp) {
            partialScreenPts.push(sp);
          }
        }

        if (partialScreenPts.length >= 2) {
          // Soft outer glow
          ctx.save();
          ctx.strokeStyle = plot.color;
          ctx.globalAlpha = seg.dashed ? 0.14 : 0.22;
          ctx.lineWidth = seg.dashed ? 3.5 : 5.5;
          ctx.lineCap = "round";
          if (seg.dashed) {
            ctx.setLineDash([6, 6]);
          }
          drawArcPolyline(ctx, partialScreenPts, jumpThresholdPx);
          ctx.restore();

          // Sharp core arc
          ctx.save();
          ctx.strokeStyle = plot.color;
          ctx.globalAlpha = seg.dashed ? 0.8 : 0.95;
          ctx.lineWidth = seg.dashed ? 1.8 : 2.2;
          ctx.lineCap = "round";
          if (seg.dashed) {
            ctx.setLineDash([6, 5]);
          }
          drawArcPolyline(ctx, partialScreenPts, jumpThresholdPx);
          ctx.restore();

          // Flying pulse head during active replay
          if (
            isPlaying &&
            segFraction > 0 &&
            segFraction < 1 &&
            partialScreenPts.length > 0
          ) {
            const head = partialScreenPts[partialScreenPts.length - 1];
            ctx.save();
            ctx.beginPath();
            ctx.arc(head[0], head[1], 7, 0, Math.PI * 2);
            ctx.fillStyle = plot.color;
            ctx.globalAlpha = 0.28;
            ctx.fill();

            ctx.beginPath();
            ctx.arc(head[0], head[1], 3.2, 0, Math.PI * 2);
            ctx.fillStyle = "#ffffff";
            ctx.globalAlpha = 1;
            ctx.fill();
            ctx.restore();
          }
        }
      });

      // Map each point to its segment arrival threshold for accurate replay fade-in
      let segIndexCursor = 0;
      plot.points.forEach((pt, ptIdx) => {
        if (
          ptIdx > 0 &&
          !isSameCoord(
            plot.points[ptIdx - 1].lon,
            plot.points[ptIdx - 1].lat,
            pt.lon,
            pt.lat,
          )
        ) {
          segIndexCursor += 1;
        }

        const sp = toScreen(pt.lon, pt.lat);
        if (!sp) {
          return;
        }
        const [x, y] = sp;
        allProjected.push({ point: pt, x, y });

        const reachedInReplay =
          totalSegs === 0 || segIndexCursor <= segProgressFloat + 0.02;
        const isHighlighted =
          highlightedHop !== null &&
          highlightedHop.nodeId === pt.nodeId &&
          highlightedHop.ttl === pt.ttl;

        ctx.save();
        ctx.globalAlpha = reachedInReplay ? 1 : 0.25;

        if (isHighlighted) {
          ctx.beginPath();
          ctx.arc(x, y, 12, 0, Math.PI * 2);
          ctx.fillStyle = pt.color;
          ctx.globalAlpha = 0.24;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(x, y, 8.2, 0, Math.PI * 2);
          ctx.strokeStyle = palette.highlightRing;
          ctx.globalAlpha = 0.92;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.globalAlpha = 1;
        }

        if (pt.kind === "origin" || pt.isOrigin) {
          ctx.beginPath();
          ctx.arc(x, y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = palette.markerCore;
          ctx.fill();
          ctx.strokeStyle = pt.color;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        } else if (pt.kind === "destination") {
          ctx.beginPath();
          ctx.arc(x, y, 7.2, 0, Math.PI * 2);
          ctx.strokeStyle = pt.color;
          ctx.globalAlpha = reachedInReplay ? 0.52 : 0.2;
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.globalAlpha = reachedInReplay ? 1 : 0.25;
          ctx.beginPath();
          ctx.arc(x, y, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = pt.color;
          ctx.fill();
          ctx.strokeStyle = palette.markerCore;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(x, y, isHighlighted ? 4.8 : 3.8, 0, Math.PI * 2);
          ctx.fillStyle = pt.color;
          ctx.fill();
          ctx.strokeStyle = palette.markerCore;
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        ctx.restore();
      });
    }

    projectedPointsRef.current = allProjected;

    // Draw non-overlapping city labels that avoid both other labels and marker dots
    const placedBoxes: LabelBox[] = [];
    const seenLabelKeys = new Set<string>();
    ctx.save();
    ctx.font =
      '500 10px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = "middle";

    const sortedForLabels = [...allProjected].sort((a, b) => {
      const scoreOf = (item: ProjectedPoint) => {
        if (
          highlightedHop &&
          highlightedHop.nodeId === item.point.nodeId &&
          highlightedHop.ttl === item.point.ttl
        ) {
          return 4;
        }
        if (item.point.kind === "destination") return 3;
        if (item.point.kind === "origin" || item.point.isOrigin) return 2;
        return 1;
      };
      return scoreOf(b) - scoreOf(a);
    });

    for (const item of sortedForLabels) {
      if (
        item.x < 12 ||
        item.x > width - 12 ||
        item.y < 12 ||
        item.y > height - 12
      ) {
        continue;
      }

      const labelText =
        item.point.geo.city ??
        item.point.geo.country ??
        formatGeoLabel(item.point.geo);
      if (!labelText) {
        continue;
      }

      const dedupeKey = `${labelText}@${Math.round(item.x / 10)},${Math.round(item.y / 10)}`;
      if (seenLabelKeys.has(dedupeKey)) {
        continue;
      }

      const textWidth = ctx.measureText(labelText).width;
      const padX = 5;
      const boxW = textWidth + padX * 2;
      const boxH = 16;

      // Try 4 placements around the marker: right, left, above, below
      const candidates: readonly LabelBox[] = [
        { x: item.x + 10, y: item.y - boxH / 2, w: boxW, h: boxH },
        { x: item.x - 10 - boxW, y: item.y - boxH / 2, w: boxW, h: boxH },
        { x: item.x - boxW / 2, y: item.y - 10 - boxH, w: boxW, h: boxH },
        { x: item.x - boxW / 2, y: item.y + 10, w: boxW, h: boxH },
      ];

      let chosen: LabelBox | null = null;
      for (const box of candidates) {
        if (
          box.x < 6 ||
          box.y < 6 ||
          box.x + box.w > width - 6 ||
          box.y + box.h > height - 6
        ) {
          continue;
        }
        if (placedBoxes.some((placed) => boxesOverlap(placed, box, 4))) {
          continue;
        }
        const hitsOtherDot = allProjected.some(
          (other) =>
            Math.hypot(other.x - item.x, other.y - item.y) > 4 &&
            boxHitsPoint(box, other.x, other.y, 6),
        );
        if (hitsOtherDot) {
          continue;
        }
        chosen = box;
        break;
      }

      if (!chosen) {
        continue;
      }

      seenLabelKeys.add(dedupeKey);
      placedBoxes.push(chosen);

      ctx.fillStyle = palette.labelBg;
      ctx.beginPath();
      ctx.roundRect(chosen.x, chosen.y, chosen.w, chosen.h, 3);
      ctx.fill();

      ctx.strokeStyle = palette.labelBorder;
      ctx.lineWidth = 0.75;
      ctx.stroke();

      ctx.fillStyle = palette.labelText;
      ctx.fillText(labelText, chosen.x + padX, chosen.y + chosen.h / 2 + 0.5);
    }

    ctx.restore();
  }, [
    highlightedHop,
    isDark,
    isHidden,
    isPlaying,
    replayProgress,
    size,
    viewport,
    visiblePlots,
  ]);

  const findClusterNear = useCallback(
    (clientX: number, clientY: number): HoveredCluster | null => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return null;
      }
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      const hits: { readonly item: ProjectedPoint; readonly dist: number }[] =
        [];
      for (const item of projectedPointsRef.current) {
        const dist = Math.hypot(item.x - x, item.y - y);
        if (dist <= 16) {
          hits.push({ item, dist });
        }
      }
      if (hits.length === 0) {
        return null;
      }

      hits.sort((a, b) => {
        const aBias = a.item.point.kind === "origin" ? 4 : 0;
        const bBias = b.item.point.kind === "origin" ? 4 : 0;
        return a.dist + aBias - (b.dist + bBias);
      });

      const primary = hits[0].item;
      const clustered = hits
        .filter(
          (entry) =>
            Math.hypot(entry.item.x - primary.x, entry.item.y - primary.y) <=
            12,
        )
        .map((entry) => entry.item);

      return {
        anchorX: primary.x,
        anchorY: primary.y,
        items: clustered,
      };
    },
    [],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    touchPointsRef.current.set(event.pointerId, { x: px, y: py });

    if (touchPointsRef.current.size === 2) {
      const pts = Array.from(touchPointsRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      dragStateRef.current.active = false;
      pinchStateRef.current = {
        active: true,
        startDist: Math.max(dist, 1),
        startMidX: (pts[0].x + pts[1].x) / 2,
        startMidY: (pts[0].y + pts[1].y) / 2,
        origTransform: viewport,
      };
      return;
    }

    dragStateRef.current = {
      active: true,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      origPanX: viewport.panX,
      origPanY: viewport.panY,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (touchPointsRef.current.has(event.pointerId)) {
      touchPointsRef.current.set(event.pointerId, {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    }

    if (pinchStateRef.current.active && touchPointsRef.current.size === 2) {
      const pts = Array.from(touchPointsRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const pinch = pinchStateRef.current;
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(
          MIN_ZOOM,
          pinch.origTransform.zoom * (dist / pinch.startDist),
        ),
      );
      const ratio = nextZoom / pinch.origTransform.zoom;
      const startCx = pinch.startMidX - size.width / 2;
      const startCy = pinch.startMidY - size.height / 2;
      const midCx = midX - size.width / 2;
      const midCy = midY - size.height / 2;

      setUserViewport({
        sig: routeSignature,
        transform: clampViewport(
          {
            zoom: nextZoom,
            panX: midCx - (startCx - pinch.origTransform.panX) * ratio,
            panY: midCy - (startCy - pinch.origTransform.panY) * ratio,
          },
          size.width,
          size.height,
        ),
      });
      return;
    }

    const drag = dragStateRef.current;
    if (drag.active) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 3) {
        drag.moved = true;
      }
      setUserViewport({
        sig: routeSignature,
        transform: clampViewport(
          {
            zoom: viewport.zoom,
            panX: drag.origPanX + dx,
            panY: drag.origPanY + dy,
          },
          size.width,
          size.height,
        ),
      });
      return;
    }

    const cluster = findClusterNear(event.clientX, event.clientY);
    setHoveredCluster(cluster);
    const primary = cluster?.items.find((item) => item.point.ttl > 0);
    if (primary) {
      onHoverHop({ nodeId: primary.point.nodeId, ttl: primary.point.ttl });
    } else if (!cluster) {
      onHoverHop(null);
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    touchPointsRef.current.delete(event.pointerId);
    if (touchPointsRef.current.size < 2) {
      pinchStateRef.current.active = false;
    }

    const drag = dragStateRef.current;
    const wasMoved = drag.moved;
    drag.active = false;
    drag.moved = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!wasMoved) {
      const cluster = findClusterNear(event.clientX, event.clientY);
      const primary = cluster?.items.find((item) => item.point.ttl > 0);
      if (primary) {
        onSelectHop({ nodeId: primary.point.nodeId, ttl: primary.point.ttl });
      }
    }
  };

  const handlePointerLeave = () => {
    if (!dragStateRef.current.active && !pinchStateRef.current.active) {
      setHoveredCluster(null);
      onHoverHop(null);
    }
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (size.width <= 0 || size.height <= 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const factor = 1.65;

    setUserViewport((prevEntry) => {
      const base =
        prevEntry !== null && prevEntry.sig === routeSignature
          ? prevEntry.transform
          : autoFitViewport;
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, base.zoom * factor),
      );
      const scaleRatio = nextZoom / base.zoom;
      const cx = mx - size.width / 2;
      const cy = my - size.height / 2;
      return {
        sig: routeSignature,
        transform: clampViewport(
          {
            zoom: nextZoom,
            panX: cx - (cx - base.panX) * scaleRatio,
            panY: cy - (cy - base.panY) * scaleRatio,
          },
          size.width,
          size.height,
        ),
      };
    });
  };

  const handleZoomBy = (factor: number) => {
    setUserViewport((prevEntry) => {
      const base =
        prevEntry !== null && prevEntry.sig === routeSignature
          ? prevEntry.transform
          : autoFitViewport;
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, base.zoom * factor),
      );
      const ratio = nextZoom / base.zoom;
      return {
        sig: routeSignature,
        transform: clampViewport(
          {
            zoom: nextZoom,
            panX: base.panX * ratio,
            panY: base.panY * ratio,
          },
          size.width,
          size.height,
        ),
      };
    });
  };

  const handleResetView = () => {
    setUserViewport(null);
  };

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

  // Tooltip anchoring (prevent right/bottom clipping, adapt height for clustered multi-route markers)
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
                setHoveredCluster(null);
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
                  <div key={point.id} className="space-y-1 py-1.5 first:pt-0 last:pb-0">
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
