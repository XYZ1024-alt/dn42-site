import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampViewport,
  computeAutoFitViewport,
  findNearestCluster,
  type HoveredCluster,
  type MapSize,
  type ProjectedPoint,
  type RoutePlot,
  type ViewportTransform,
} from "@/components/looking-glass/mtr-map-geo";
import type { HighlightedHopRef } from "@/components/looking-glass/mtr-types";

interface UseMapViewportOptions {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly projectedPointsRef: RefObject<readonly ProjectedPoint[]>;
  readonly isHidden: boolean;
  readonly routeSignature: string;
  readonly visiblePlots: readonly RoutePlot[];
  readonly onHoverHop: (ref: HighlightedHopRef | null) => void;
  readonly onSelectHop: (ref: HighlightedHopRef) => void;
}

export interface UseMapViewportResult {
  readonly size: MapSize;
  readonly viewport: ViewportTransform;
  readonly hoveredCluster: HoveredCluster | null;
  readonly clearHoveredCluster: () => void;
  readonly handleZoomBy: (factor: number) => void;
  readonly handleResetView: () => void;
  readonly handlePointerDown: (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => void;
  readonly handlePointerMove: (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => void;
  readonly handlePointerUp: (
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) => void;
  readonly handlePointerLeave: () => void;
  readonly handleDoubleClick: (
    event: ReactMouseEvent<HTMLCanvasElement>,
  ) => void;
}

export function useMapViewport({
  containerRef,
  canvasRef,
  projectedPointsRef,
  isHidden,
  routeSignature,
  visiblePlots,
  onHoverHop,
  onSelectHop,
}: UseMapViewportOptions): UseMapViewportResult {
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

  const [size, setSize] = useState<MapSize>({ width: 0, height: 0 });
  const [userViewport, setUserViewport] = useState<{
    readonly sig: string;
    readonly transform: ViewportTransform;
  } | null>(null);
  const [hoveredCluster, setHoveredCluster] = useState<HoveredCluster | null>(
    null,
  );

  const autoFitViewport = useMemo(
    () => computeAutoFitViewport(visiblePlots, size.width, size.height),
    [visiblePlots, size.height, size.width],
  );

  const viewport: ViewportTransform =
    userViewport !== null && userViewport.sig === routeSignature
      ? userViewport.transform
      : autoFitViewport;

  const viewportContextRef = useRef({
    size,
    routeSignature,
    autoFitViewport,
    viewport,
  });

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
  }, [containerRef, isHidden]);

  // Non-passive native wheel listener so preventDefault works without console warnings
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
  }, [canvasRef, isHidden]);

  const findClusterAtClientPos = useCallback(
    (clientX: number, clientY: number): HoveredCluster | null => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return null;
      }
      const rect = canvas.getBoundingClientRect();
      return findNearestCluster(
        projectedPointsRef.current,
        clientX - rect.left,
        clientY - rect.top,
      );
    },
    [canvasRef, projectedPointsRef],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      const rect = event.currentTarget.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      touchPointsRef.current.set(event.pointerId, { x: px, y: py });

      const currentViewport = viewportContextRef.current.viewport;

      if (touchPointsRef.current.size === 2) {
        const pts = Array.from(touchPointsRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        dragStateRef.current.active = false;
        pinchStateRef.current = {
          active: true,
          startDist: Math.max(dist, 1),
          startMidX: (pts[0].x + pts[1].x) / 2,
          startMidY: (pts[0].y + pts[1].y) / 2,
          origTransform: currentViewport,
        };
        return;
      }

      dragStateRef.current = {
        active: true,
        moved: false,
        startX: event.clientX,
        startY: event.clientY,
        origPanX: currentViewport.panX,
        origPanY: currentViewport.panY,
      };
    },
    [],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (touchPointsRef.current.has(event.pointerId)) {
        touchPointsRef.current.set(event.pointerId, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
      }

      const {
        size: curSize,
        routeSignature: curSig,
        viewport: curViewport,
      } = viewportContextRef.current;

      if (pinchStateRef.current.active && touchPointsRef.current.size === 2) {
        setHoveredCluster(null);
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
        const startCx = pinch.startMidX - curSize.width / 2;
        const startCy = pinch.startMidY - curSize.height / 2;
        const midCx = midX - curSize.width / 2;
        const midCy = midY - curSize.height / 2;

        setUserViewport({
          sig: curSig,
          transform: clampViewport(
            {
              zoom: nextZoom,
              panX: midCx - (startCx - pinch.origTransform.panX) * ratio,
              panY: midCy - (startCy - pinch.origTransform.panY) * ratio,
            },
            curSize.width,
            curSize.height,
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
          setHoveredCluster(null);
        }
        setUserViewport({
          sig: curSig,
          transform: clampViewport(
            {
              zoom: curViewport.zoom,
              panX: drag.origPanX + dx,
              panY: drag.origPanY + dy,
            },
            curSize.width,
            curSize.height,
          ),
        });
        return;
      }

      const cluster = findClusterAtClientPos(event.clientX, event.clientY);
      setHoveredCluster(cluster);
      const primary = cluster?.items.find((item) => item.point.ttl > 0);
      if (primary) {
        onHoverHop({ nodeId: primary.point.nodeId, ttl: primary.point.ttl });
      } else if (!cluster) {
        onHoverHop(null);
      }
    },
    [findClusterAtClientPos, onHoverHop],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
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
        const cluster = findClusterAtClientPos(event.clientX, event.clientY);
        const primary = cluster?.items.find((item) => item.point.ttl > 0);
        if (primary) {
          onSelectHop({ nodeId: primary.point.nodeId, ttl: primary.point.ttl });
        }
      }
    },
    [findClusterAtClientPos, onSelectHop],
  );

  const handlePointerLeave = useCallback(() => {
    if (!dragStateRef.current.active && !pinchStateRef.current.active) {
      setHoveredCluster(null);
      onHoverHop(null);
    }
  }, [onHoverHop]);

  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLCanvasElement>) => {
      const {
        size: curSize,
        routeSignature: curSig,
        autoFitViewport: curAutoFit,
      } = viewportContextRef.current;
      if (curSize.width <= 0 || curSize.height <= 0) {
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      const factor = 1.65;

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
    },
    [],
  );

  const handleZoomBy = useCallback((factor: number) => {
    const {
      size: curSize,
      routeSignature: curSig,
      autoFitViewport: curAutoFit,
    } = viewportContextRef.current;
    setUserViewport((prevEntry) => {
      const base =
        prevEntry !== null && prevEntry.sig === curSig
          ? prevEntry.transform
          : curAutoFit;
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, base.zoom * factor),
      );
      const ratio = nextZoom / base.zoom;
      return {
        sig: curSig,
        transform: clampViewport(
          {
            zoom: nextZoom,
            panX: base.panX * ratio,
            panY: base.panY * ratio,
          },
          curSize.width,
          curSize.height,
        ),
      };
    });
  }, []);

  const handleResetView = useCallback(() => {
    setUserViewport(null);
  }, []);

  const clearHoveredCluster = useCallback(() => {
    setHoveredCluster(null);
  }, []);

  return {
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
  };
}
