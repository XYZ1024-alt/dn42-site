import { useEffect, useState } from "react";
import { Menu, Moon, Network, Sun, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/context/use-locale";
import { useTheme } from "@/context/use-theme";
import { cn } from "@/lib/utils";

export type SectionId = "overview" | "status" | "peering" | "looking-glass";

interface SiteHeaderProps {
  readonly networkName: string;
  readonly asn: number;
}

const SECTION_IDS: readonly SectionId[] = [
  "overview",
  "status",
  "peering",
  "looking-glass",
];

export function SiteHeader({ networkName, asn }: SiteHeaderProps) {
  const { locale, messages, setLocale } = useLocale();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [activeSection, setActiveSection] = useState<SectionId>("overview");
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let rafId: number | null = null;

    const computeActiveSection = (): SectionId => {
      const scrollBottom = window.innerHeight + window.scrollY;
      const docHeight = document.documentElement.scrollHeight;
      if (docHeight > window.innerHeight && scrollBottom >= docHeight - 24) {
        return "looking-glass";
      }

      let current: SectionId = "overview";
      for (const id of SECTION_IDS) {
        const el = document.getElementById(id);
        if (!el) {
          continue;
        }
        if (el.getBoundingClientRect().top <= 120) {
          current = id;
        }
      }
      return current;
    };

    const scheduleUpdate = () => {
      if (rafId !== null) {
        return;
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setActiveSection(computeActiveSection());
      });
    };

    scheduleUpdate();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, []);

  const navItems: readonly { readonly id: SectionId; readonly label: string }[] =
    [
      { id: "overview", label: messages.nav.overview },
      { id: "status", label: messages.nav.status },
      { id: "peering", label: messages.nav.peering },
      { id: "looking-glass", label: messages.nav.lookingGlass },
    ];

  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <a
          href="#overview"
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
        </a>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-1 md:flex"
        >
          {navItems.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <a
                key={item.id}
                href={`#${item.id}`}
                onClick={() => setActiveSection(item.id)}
                aria-current={isActive ? "location" : undefined}
                className={cn(
                  "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                  isActive
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="flex items-center gap-1.5">
          <div
            role="group"
            aria-label={messages.nav.switchLanguage}
            className="inline-flex h-8 items-center rounded-md border border-border bg-muted/50 p-0.5 text-xs"
          >
            <button
              type="button"
              onClick={() => setLocale("en")}
              aria-pressed={locale === "en"}
              className={cn(
                "cursor-pointer rounded-sm px-2 py-1 font-medium transition-colors",
                locale === "en"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLocale("zh-CN")}
              aria-pressed={locale === "zh-CN"}
              className={cn(
                "cursor-pointer rounded-sm px-2 py-1 font-medium transition-colors",
                locale === "zh-CN"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              中文
            </button>
          </div>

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
            onClick={() => setMenuOpen((prev) => !prev)}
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
              const isActive = activeSection === item.id;
              return (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  onClick={() => {
                    setActiveSection(item.id);
                    setMenuOpen(false);
                  }}
                  aria-current={isActive ? "location" : undefined}
                  className={cn(
                    "rounded-md px-3 py-2 text-sm font-medium transition-colors",
                    isActive
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {item.label}
                </a>
              );
            })}
          </div>
        </nav>
      ) : null}
    </header>
  );
}
