import {
  geoGraticule10,
  geoInterpolate,
  geoNaturalEarth1,
  type GeoProjection,
} from "d3-geo";
import { feature, mesh } from "topojson-client";
import worldTopology from "world-atlas/countries-110m.json";
import type { GeoPoint, MtrHop, MtrHost } from "@/api/schemas";
import {
  getRoutePalette,
  type MtrNodeRunState,
} from "@/components/looking-glass/mtr-types";

export const LAND_GEO = feature(worldTopology, worldTopology.objects.land);
export const BORDERS_GEO = mesh(
  worldTopology,
  worldTopology.objects.countries,
  (a, b) => a !== b,
);
export const GRATICULE_GEO = geoGraticule10();

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 12;
export const REPLAY_DURATION_MS = 2_400;
export const ARC_SAMPLE_STEPS = 48;
export const SAME_COORD_THRESHOLD_DEG = 0.08;

export interface MapSize {
  readonly width: number;
  readonly height: number;
}

export interface MapPoint {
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

export interface MapSegment {
  readonly from: MapPoint;
  readonly to: MapPoint;
  readonly dashed: boolean;
  readonly skippedHops: number;
  readonly samples: readonly (readonly [number, number])[];
}

export interface RoutePlot {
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

export interface ProjectedPoint {
  readonly point: MapPoint;
  readonly x: number;
  readonly y: number;
}

export interface HoveredCluster {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly items: readonly ProjectedPoint[];
}

export interface ViewportTransform {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

export interface LabelBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export function isValidGeoPoint(geo: GeoPoint | undefined): geo is GeoPoint {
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

export function isSameCoord(
  aLon: number,
  aLat: number,
  bLon: number,
  bLat: number,
): boolean {
  return Math.hypot(aLon - bLon, aLat - bLat) < SAME_COORD_THRESHOLD_DEG;
}

export function isSameTransform(
  a: ViewportTransform,
  b: ViewportTransform,
): boolean {
  return (
    Math.abs(a.zoom - b.zoom) < 1e-4 &&
    Math.abs(a.panX - b.panX) < 0.1 &&
    Math.abs(a.panY - b.panY) < 0.1
  );
}

export function formatGeoLabel(geo: GeoPoint): string {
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

export function sampleGreatCircle(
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

export function buildRoutePlots(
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

export function createBaseProjection(
  width: number,
  height: number,
): GeoProjection {
  return geoNaturalEarth1().fitExtent(
    [
      [18, 16],
      [width - 18, height - 16],
    ],
    { type: "Sphere" },
  );
}

export function clampViewport(
  next: ViewportTransform,
  width: number,
  height: number,
): ViewportTransform {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next.zoom));
  const maxPanX = Math.max(
    width * 0.55 * (zoom - 1) + width * 0.12,
    width * 0.15,
  );
  const maxPanY = Math.max(
    height * 0.55 * (zoom - 1) + height * 0.12,
    height * 0.15,
  );
  return {
    zoom,
    panX: Math.min(maxPanX, Math.max(-maxPanX, next.panX)),
    panY: Math.min(maxPanY, Math.max(-maxPanY, next.panY)),
  };
}

export function computeAutoFitViewport(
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

export function boxesOverlap(a: LabelBox, b: LabelBox, margin: number): boolean {
  return !(
    a.x + a.w + margin < b.x ||
    b.x + b.w + margin < a.x ||
    a.y + a.h + margin < b.y ||
    b.y + b.h + margin < a.y
  );
}

export function boxHitsPoint(
  box: LabelBox,
  px: number,
  py: number,
  pad: number,
): boolean {
  return (
    px >= box.x - pad &&
    px <= box.x + box.w + pad &&
    py >= box.y - pad &&
    py <= box.y + box.h + pad
  );
}

export function findNearestCluster(
  projectedPoints: readonly ProjectedPoint[],
  x: number,
  y: number,
): HoveredCluster | null {
  const hits: { readonly item: ProjectedPoint; readonly dist: number }[] = [];
  for (const item of projectedPoints) {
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
        Math.hypot(entry.item.x - primary.x, entry.item.y - primary.y) <= 12,
    )
    .map((entry) => entry.item);

  return {
    anchorX: primary.x,
    anchorY: primary.y,
    items: clustered,
  };
}
