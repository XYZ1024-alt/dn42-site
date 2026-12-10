import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  GitBranch,
  Globe,
  RefreshCw,
  Server,
  Terminal,
} from "lucide-react";
import { Link } from "wouter";
import { useNetworkInfo, useNetworkStatus } from "@/api/client";
import { CopyButton } from "@/components/common/copy-button";
import { CountryFlag } from "@/components/common/country-flag";
import { NodeHealthPill } from "@/components/common/status-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocale } from "@/context/use-locale";
import { formatCount, formatLatency } from "@/lib/format";
import { buildStatusPath, preloadRoutePage, ROUTES } from "@/routes";

export function OverviewPage() {
  const { locale, messages } = useLocale();
  const {
    data: info,
    error: infoError,
    isLoading: infoLoading,
    mutate: refreshInfo,
  } = useNetworkInfo();
  const { data: status, isLoading: statusLoading } = useNetworkStatus();

  const network = info?.network;
  const summary = status?.summary;

  const asnString = network ? `AS${network.asn}` : "AS4242423367";

  return (
    <section
      aria-labelledby="overview-heading"
      className="relative overflow-hidden"
    >
      <div
        aria-hidden="true"
        className="net-grid-bg pointer-events-none absolute inset-0 opacity-[0.22] mask-[linear-gradient(to_bottom,black_20%,transparent_95%)] dark:opacity-[0.18]"
      />

      <div className="relative mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        {infoError && !info ? (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
            <div className="flex items-center gap-2">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <span>{messages.overview.loadError}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                void refreshInfo();
              }}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              {messages.common.retry}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-3.5">
            <h1
              id="overview-heading"
              className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl"
            >
              {infoLoading && !network ? (
                <Skeleton className="h-9 w-56" />
              ) : (
                (network?.name ?? "XYZ1024 DN42")
              )}
            </h1>

            <div className="flex flex-wrap items-center gap-2">
              {infoLoading && !network ? (
                <>
                  <Skeleton className="h-9 w-40 rounded-md" />
                  <Skeleton className="h-9 w-48 rounded-md" />
                  <Skeleton className="h-9 w-52 rounded-md" />
                </>
              ) : (
                <>
                  <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 shadow-2xs">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      {messages.overview.asnLabel}
                    </span>
                    <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                      {asnString}
                    </span>
                    <CopyButton
                      value={asnString}
                      ariaLabel={`${messages.common.copy} ${messages.overview.asnLabel}`}
                    />
                  </div>

                  <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 shadow-2xs">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      IPv4
                    </span>
                    <span className="font-mono text-sm font-medium text-foreground tabular-nums">
                      {network?.ipv4Cidr ?? "172.20.17.64/27"}
                    </span>
                    <CopyButton
                      value={network?.ipv4Cidr ?? "172.20.17.64/27"}
                      ariaLabel={`${messages.common.copy} ${messages.overview.ipv4Prefix}`}
                    />
                  </div>

                  <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 shadow-2xs">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      IPv6
                    </span>
                    <span className="font-mono text-sm font-medium text-foreground tabular-nums">
                      {network?.ipv6Cidr ?? "fdb2:ccc1:c5d1::/48"}
                    </span>
                    <CopyButton
                      value={network?.ipv6Cidr ?? "fdb2:ccc1:c5d1::/48"}
                      ariaLabel={`${messages.common.copy} ${messages.overview.ipv6Prefix}`}
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="sm">
              <Link
                href={ROUTES.lookingGlass}
                onPointerEnter={() => preloadRoutePage("lookingGlass")}
                onFocus={() => preloadRoutePage("lookingGlass")}
              >
                <Terminal className="size-3.5" aria-hidden="true" />
                <span>{messages.overview.jumpLookingGlass}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link
                href={ROUTES.peering}
                onPointerEnter={() => preloadRoutePage("peering")}
                onFocus={() => preloadRoutePage("peering")}
              >
                <span>{messages.overview.jumpPeering}</span>
                <ArrowUpRight className="size-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>

        {/* Global Telemetry KPI Strip */}
        <div className="mt-7 grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-card shadow-2xs lg:grid-cols-4">
          <div className="border-r border-b border-border p-4 lg:border-b-0">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{messages.overview.kpiNodesOnline}</span>
              <Server className="size-3.5" aria-hidden="true" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums">
              {statusLoading && !summary ? (
                <Skeleton className="h-8 w-16" />
              ) : summary ? (
                <>
                  <span>{summary.onlineNodes}</span>
                  <span className="text-base font-normal text-muted-foreground">
                    /{summary.totalNodes}
                  </span>
                </>
              ) : (
                messages.common.noData
              )}
            </div>
          </div>

          <div className="border-b border-border p-4 lg:border-r lg:border-b-0">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{messages.overview.kpiEbgpSessions}</span>
              <GitBranch className="size-3.5" aria-hidden="true" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums">
              {statusLoading && !summary ? (
                <Skeleton className="h-8 w-16" />
              ) : summary ? (
                <>
                  <span>{summary.establishedEbgpPeers}</span>
                  <span className="text-base font-normal text-muted-foreground">
                    /{summary.totalEbgpPeers}
                  </span>
                </>
              ) : (
                messages.common.noData
              )}
            </div>
          </div>

          <div className="border-r border-border p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{messages.overview.kpiIpv4Routes}</span>
              <Globe className="size-3.5" aria-hidden="true" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums">
              {statusLoading && !summary ? (
                <Skeleton className="h-8 w-20" />
              ) : summary ? (
                formatCount(summary.totalIpv4Routes, locale)
              ) : (
                messages.common.noData
              )}
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{messages.overview.kpiIpv6Routes}</span>
              <Activity className="size-3.5" aria-hidden="true" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tracking-tight tabular-nums">
              {statusLoading && !summary ? (
                <Skeleton className="h-8 w-20" />
              ) : summary ? (
                formatCount(summary.totalIpv6Routes, locale)
              ) : (
                messages.common.noData
              )}
            </div>
          </div>
        </div>

        {/* Concise Node Health Strip */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {statusLoading && !status ? (
            <>
              <Skeleton className="h-20 rounded-lg" />
              <Skeleton className="h-20 rounded-lg" />
            </>
          ) : (
            (status?.nodes ?? []).map((node) => {
              const establishedCount = node.ebgpPeers.filter(
                (peer) => peer.state === "established",
              ).length;
              return (
                <Link
                  key={node.id}
                  href={buildStatusPath(node.id)}
                  onPointerEnter={() => preloadRoutePage("status")}
                  onFocus={() => preloadRoutePage("status")}
                  className="group flex items-center justify-between gap-4 rounded-lg border border-border bg-card/85 px-4 py-3 text-left transition-colors hover:border-foreground/30 hover:bg-card"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CountryFlag
                        countryCode={node.countryCode}
                        size={18}
                        className="size-[18px]"
                      />
                      <span className="text-sm font-semibold text-foreground">
                        {node.name}
                      </span>
                      {node.role === "primary" ? (
                        <Badge
                          variant="outline"
                          className="h-5 px-1.5 text-[10px] font-medium uppercase"
                        >
                          {messages.common.primary}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                      <span>
                        eBGP {establishedCount}/{node.ebgpPeers.length}
                      </span>
                      <span>
                        v4 {formatCount(node.routes.ipv4, locale)}
                      </span>
                      <span>
                        v6 {formatCount(node.routes.ipv6, locale)}
                      </span>
                      {node.birdVersion ? (
                        <span>BIRD {node.birdVersion}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <NodeHealthPill status={node.status} />
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {messages.overview.latency}{" "}
                      {node.status === "offline"
                        ? messages.common.noData
                        : formatLatency(node.latencyMs)}
                    </span>
                  </div>
                </Link>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
