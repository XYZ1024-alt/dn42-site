import { geoPath, type GeoProjection } from "d3-geo";
import {
  BORDERS_GEO,
  GRATICULE_GEO,
  LAND_GEO,
  boxHitsPoint,
  boxesOverlap,
  createBaseProjection,
  formatGeoLabel,
  isSameCoord,
  isSameTransform,
  type LabelBox,
  type MapSize,
  type ProjectedPoint,
  type RoutePlot,
  type ViewportTransform,
} from "@/components/looking-glass/mtr-map-geo";
import type { HighlightedHopRef } from "@/components/looking-glass/mtr-types";

export interface BaseMapCache {
  readonly canvas: HTMLCanvasElement;
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly isDark: boolean;
  readonly transform: ViewportTransform;
}

export interface MapCanvasPalette {
  readonly ocean: string;
  readonly graticule: string;
  readonly landFill: string;
  readonly landStroke: string;
  readonly borders: string;
  readonly labelBg: string;
  readonly labelBorder: string;
  readonly labelText: string;
  readonly markerCore: string;
  readonly highlightRing: string;
}

export interface RenderMtrMapParams {
  readonly canvas: HTMLCanvasElement;
  readonly size: MapSize;
  readonly viewport: ViewportTransform;
  readonly isDark: boolean;
  readonly visiblePlots: readonly RoutePlot[];
  readonly highlightedHop: HighlightedHopRef | null;
  readonly replayProgress: number;
  readonly isPlaying: boolean;
  readonly baseCache: BaseMapCache | null;
  readonly forceRasterizeBaseMap: boolean;
}

export interface RenderMtrMapResult {
  readonly baseCache: BaseMapCache;
  readonly projectedPoints: readonly ProjectedPoint[];
  readonly baseMapMatchesViewport: boolean;
}

export function getMapPalette(isDark: boolean): MapCanvasPalette {
  if (isDark) {
    return {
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
    };
  }
  return {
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
}

function rasterizeBaseMap(
  prevCache: BaseMapCache | null,
  width: number,
  height: number,
  dpr: number,
  isDark: boolean,
  transform: ViewportTransform,
  palette: MapCanvasPalette,
  baseProjection: GeoProjection,
): BaseMapCache {
  const pixelW = Math.round(width * dpr);
  const pixelH = Math.round(height * dpr);
  const offscreen = prevCache?.canvas ?? document.createElement("canvas");
  if (offscreen.width !== pixelW || offscreen.height !== pixelH) {
    offscreen.width = pixelW;
    offscreen.height = pixelH;
  }

  const offCtx = offscreen.getContext("2d");
  if (offCtx) {
    const { zoom, panX, panY } = transform;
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

  return {
    canvas: offscreen,
    width,
    height,
    dpr,
    isDark,
    transform,
  };
}

function drawCompositeBaseMap(
  ctx: CanvasRenderingContext2D,
  cache: BaseMapCache,
  width: number,
  height: number,
  viewport: ViewportTransform,
  oceanColor: string,
): void {
  if (isSameTransform(cache.transform, viewport)) {
    ctx.drawImage(cache.canvas, 0, 0, width, height);
    return;
  }

  // Fast affine warp of the cached offscreen basemap during pan/zoom for 60fps interaction
  ctx.fillStyle = oceanColor;
  ctx.fillRect(0, 0, width, height);

  const relScale = viewport.zoom / cache.transform.zoom;
  const offsetX =
    width / 2 + viewport.panX - relScale * (width / 2 + cache.transform.panX);
  const offsetY =
    height / 2 + viewport.panY - relScale * (height / 2 + cache.transform.panY);

  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(relScale, relScale);
  ctx.drawImage(cache.canvas, 0, 0, width, height);
  ctx.restore();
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

function drawCityLabels(
  ctx: CanvasRenderingContext2D,
  allProjected: readonly ProjectedPoint[],
  highlightedHop: HighlightedHopRef | null,
  width: number,
  height: number,
  palette: MapCanvasPalette,
): void {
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
}

export function renderMtrMapFrame({
  canvas,
  size,
  viewport,
  isDark,
  visiblePlots,
  highlightedHop,
  replayProgress,
  isPlaying,
  baseCache: prevBaseCache,
  forceRasterizeBaseMap,
}: RenderMtrMapParams): RenderMtrMapResult | null {
  if (size.width <= 0 || size.height <= 0) {
    return null;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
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
  const palette = getMapPalette(isDark);
  const baseProjection = createBaseProjection(width, height);

  const isStructuralMismatch =
    prevBaseCache === null ||
    prevBaseCache.width !== width ||
    prevBaseCache.height !== height ||
    prevBaseCache.dpr !== dpr ||
    prevBaseCache.isDark !== isDark;

  let baseCache = prevBaseCache;
  if (
    isStructuralMismatch ||
    (forceRasterizeBaseMap &&
      (baseCache === null || !isSameTransform(baseCache.transform, viewport)))
  ) {
    baseCache = rasterizeBaseMap(
      prevBaseCache,
      width,
      height,
      dpr,
      isDark,
      viewport,
      palette,
      baseProjection,
    );
  }

  // TypeScript narrowing guard; baseCache is always non-null after the branch above
  const activeBaseCache = baseCache;
  if (!activeBaseCache) {
    return null;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCompositeBaseMap(
    ctx,
    activeBaseCache,
    width,
    height,
    viewport,
    palette.ocean,
  );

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

  drawCityLabels(ctx, allProjected, highlightedHop, width, height, palette);

  return {
    baseCache: activeBaseCache,
    projectedPoints: allProjected,
    baseMapMatchesViewport: isSameTransform(activeBaseCache.transform, viewport),
  };
}
