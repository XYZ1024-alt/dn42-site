import { useState } from "react";
import { Menu, Moon, Network, Sun, X } from "lucide-react";
import { Link, useLocation } from "wouter";
import { I18nSwitch } from "@/components/common/i18n-switch";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/use-locale";
import { useTheme } from "@/context/use-theme";
import { cn } from "@/lib/utils";
import {
  isRouteActive,
  preloadRoutePage,
  ROUTES,
  type RouteKey,
  type RoutePath,
} from "@/routes";

interface SiteHeaderProps {
  readonly networkName: string;
  readonly asn: number;
}

interface NavItem {
  readonly key: RouteKey;
  readonly path: RoutePath;
  readonly label: string;
}

export function SiteHeader({ networkName, asn }: SiteHeaderProps) {
  const { messages } = useLocale();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [location] = useLocation();
  const [openMenuLocation, setOpenMenuLocation] = useState<string | null>(null);

  const menuOpen = openMenuLocation === location;

  const navItems: readonly NavItem[] = [
    { key: "overview", path: ROUTES.overview, label: messages.nav.overview },
    { key: "status", path: ROUTES.status, label: messages.nav.status },
    { key: "peering", path: ROUTES.peering, label: messages.nav.peering },
    {
      key: "lookingGlass",
      path: ROUTES.lookingGlass,
      label: messages.nav.lookingGlass,
    },
  ];

  const closeMenu = () => setOpenMenuLocation(null);
  const toggleMenu = () =>
    setOpenMenuLocation((current) => (current === location ? null : location));

  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link
          href={ROUTES.overview}
          onClick={closeMenu}
          className="flex min-w-0 items-center gap-2.5 text-foreground transition-opacity hover:opacity-85"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-card shadow-2xs">
            <Network className="size-4 text-foreground" aria-hidden="true" />
          </span>
          <span className="truncate text-sm font-semibold tracking-tight">
            {networkName}
          </span>
          <span className="hidden rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums sm:inline-block">
            AS{asn}
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-1 md:flex"
        >
          {navItems.map((item) => {
            const isActive = isRouteActive(location, item.path);
            return (
              <Link
                key={item.key}
                href={item.path}
                onPointerEnter={() => preloadRoutePage(item.key)}
                onFocus={() => preloadRoutePage(item.key)}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  isActive
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-1.5">
          <I18nSwitch />

          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={toggleTheme}
            aria-label={
              resolvedTheme === "dark"
                ? messages.nav.switchToLight
                : messages.nav.switchToDark
            }
            title={
              resolvedTheme === "dark"
                ? messages.nav.switchToLight
                : messages.nav.switchToDark
            }
          >
            {resolvedTheme === "dark" ? (
              <Sun className="size-4" aria-hidden="true" />
            ) : (
              <Moon className="size-4" aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="md:hidden"
            onClick={toggleMenu}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav"
            aria-label={
              menuOpen ? messages.nav.closeMenu : messages.nav.openMenu
            }
          >
            {menuOpen ? (
              <X className="size-4" aria-hidden="true" />
            ) : (
              <Menu className="size-4" aria-hidden="true" />
            )}
          </Button>
        </div>
      </div>

      {menuOpen ? (
        <nav
          id="mobile-nav"
          aria-label="Mobile"
          className="border-t border-border bg-background px-4 py-2 md:hidden"
        >
          <div className="flex flex-col gap-1">
            {navItems.map((item) => {
              const isActive = isRouteActive(location, item.path);
              return (
                <Link
                  key={item.key}
                  href={item.path}
                  onClick={closeMenu}
                  onPointerEnter={() => preloadRoutePage(item.key)}
                  onFocus={() => preloadRoutePage(item.key)}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "rounded-md px-3 py-2 text-sm font-medium transition-colors",
                    isActive
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </nav>
      ) : null}
    </header>
  );
}
