import { lazy, Suspense, useEffect, useRef } from "react";
import { Redirect, Route, Switch, useLocation } from "wouter";
import { useNetworkInfo } from "@/api/client";
import { AppErrorBoundary } from "@/components/common/error-boundary";
import { SiteFooter } from "@/components/layout/site-footer";
import { SiteHeader } from "@/components/layout/site-header";
import { Skeleton } from "@/components/ui/skeleton";
import { LocaleProvider } from "@/context/locale-context";
import { ThemeProvider } from "@/context/theme-context";
import { useLocale } from "@/context/use-locale";
import { OverviewPage } from "@/pages/overview-page";
import {
  loadBgpStatusPage,
  loadLookingGlassPage,
  loadPeeringPage,
  resolveRouteKey,
  ROUTES,
} from "@/routes";

const BgpStatusPage = lazy(() =>
  loadBgpStatusPage().then((mod) => ({ default: mod.BgpStatusPage })),
);
const PeeringPage = lazy(() =>
  loadPeeringPage().then((mod) => ({ default: mod.PeeringPage })),
);
const LookingGlassPage = lazy(() =>
  loadLookingGlassPage().then((mod) => ({ default: mod.LookingGlassPage })),
);

function PageFallback() {
  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-8 sm:px-6 sm:py-10">
      <Skeleton className="h-8 w-44" />
      <Skeleton className="h-36 w-full rounded-lg" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Skeleton className="h-44 rounded-lg" />
        <Skeleton className="h-44 rounded-lg" />
      </div>
    </div>
  );
}

function PortalShell() {
  const { data: info } = useNetworkInfo();
  const { messages } = useLocale();
  const [location] = useLocation();
  const prevLocationRef = useRef(location);

  const networkName = info?.network.name ?? "XYZ1024 DN42";
  const asn = info?.network.asn ?? 4242423367;
  const contacts = info?.network.contacts ?? [];

  useEffect(() => {
    if (prevLocationRef.current !== location) {
      prevLocationRef.current = location;
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [location]);

  useEffect(() => {
    const routeKey = resolveRouteKey(location);
    if (!routeKey || routeKey === "overview") {
      document.title = `${networkName} · AS${asn}`;
      return;
    }

    const sectionTitle =
      routeKey === "status"
        ? messages.nav.status
        : routeKey === "peering"
          ? messages.nav.peering
          : messages.nav.lookingGlass;
    document.title = `${sectionTitle} · ${networkName}`;
  }, [asn, location, messages.nav, networkName]);

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader networkName={networkName} asn={asn} />

      <main className="flex-1">
        <AppErrorBoundary resetKeys={[location]}>
          <Suspense fallback={<PageFallback />}>
            <Switch>
              <Route path={ROUTES.overview} component={OverviewPage} />
              <Route path={ROUTES.status} component={BgpStatusPage} />
              <Route path={ROUTES.peering} component={PeeringPage} />
              <Route path={ROUTES.lookingGlass} component={LookingGlassPage} />
              <Route>{() => <Redirect to={ROUTES.overview} replace />}</Route>
            </Switch>
          </Suspense>
        </AppErrorBoundary>
      </main>

      <SiteFooter networkName={networkName} asn={asn} contacts={contacts} />
    </div>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <LocaleProvider>
        <PortalShell />
      </LocaleProvider>
    </ThemeProvider>
  );
}
