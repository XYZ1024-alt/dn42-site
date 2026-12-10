export const ROUTES = {
  overview: "/",
  status: "/status",
  peering: "/peering",
  lookingGlass: "/looking-glass",
} as const;

export type RouteKey = keyof typeof ROUTES;
export type RoutePath = (typeof ROUTES)[RouteKey];

export function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname || "/";
}

export function isRouteActive(
  currentLocation: string,
  targetPath: RoutePath,
): boolean {
  return normalizePathname(currentLocation) === targetPath;
}

export function resolveRouteKey(pathname: string): RouteKey | null {
  const normalized = normalizePathname(pathname);
  if (normalized === ROUTES.overview) {
    return "overview";
  }
  if (normalized === ROUTES.status) {
    return "status";
  }
  if (normalized === ROUTES.peering) {
    return "peering";
  }
  if (normalized === ROUTES.lookingGlass) {
    return "lookingGlass";
  }
  return null;
}

export function buildStatusPath(nodeId?: string): string {
  if (!nodeId || nodeId === "all") {
    return ROUTES.status;
  }
  return `${ROUTES.status}?node=${encodeURIComponent(nodeId)}`;
}

export const loadBgpStatusPage = () => import("@/pages/bgp-status-page");
export const loadPeeringPage = () => import("@/pages/peering-page");
export const loadLookingGlassPage = () => import("@/pages/looking-glass-page");

const preloadedRoutes = new Set<RouteKey>(["overview"]);

export function preloadRoutePage(key: RouteKey): void {
  if (preloadedRoutes.has(key)) {
    return;
  }
  preloadedRoutes.add(key);

  const loader =
    key === "status"
      ? loadBgpStatusPage
      : key === "peering"
        ? loadPeeringPage
        : key === "lookingGlass"
          ? loadLookingGlassPage
          : null;

  if (!loader) {
    return;
  }

  void loader().catch((error: Error) => {
    preloadedRoutes.delete(key);
    console.error(`[router] Failed to preload route "${key}":`, error);
  });
}
