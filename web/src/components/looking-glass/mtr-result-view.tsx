import { Fragment, useMemo, useState, type KeyboardEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  CornerDownRight,
  Layers,
  MapPin,
  Trash2,
} from "lucide-react";
import type {
  GeoPoint,
  LgStreamLine,
  LgStreamMtr,
  MtrHost,
  MtrMplsLabel,
} from "@/api/schemas";
import { CopyButton } from "@/components/common/copy-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useLocale } from "@/context/use-locale";
import { formatDurationMs, formatLossPct, formatRttMs } from "@/lib/format";
import { cn } from "@/lib/utils";

type MtrViewMode = "table" | "log";

export interface MtrNodeTabItem {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly dotClass: string;
  readonly hopCount: number;
}

interface MtrResultViewProps {
  readonly result: LgStreamMtr;
  readonly progressLines: readonly LgStreamLine[];
  readonly nodeTabs?: readonly MtrNodeTabItem[];
  readonly activeNodeId?: string;
  readonly onSelectNodeTab?: (nodeId: string) => void;
  readonly highlightedTtl?: number | null;
  readonly onHoverTtl?: (ttl: number | null) => void;
  readonly onSelectTtl?: (ttl: number) => void;
  readonly onClear?: () => void;
}

function getLossColorClass(lossPct: number): string {
  if (lossPct >= 50) {
    return "text-rose-600 dark:text-rose-400";
  }
  if (lossPct > 0) {
    return "text-amber-600 dark:text-amber-400";
  }
  return "text-emerald-600 dark:text-emerald-400";
}

function formatMplsTitle(item: MtrMplsLabel): string {
  return `MPLS Label=${item.label} TC=${item.tc} S=${item.bottom ? 1 : 0} TTL=${item.ttl}`;
}

function formatGeoShort(geo: GeoPoint | undefined): string | null {
  if (!geo) {
    return null;
  }
  if (geo.city && geo.countryCode) {
    return `${geo.city}, ${geo.countryCode}`;
  }
  if (geo.city && geo.country) {
    return `${geo.city}, ${geo.country}`;
  }
  return geo.city ?? geo.country ?? geo.countryCode ?? null;
}

function formatMtrPlainText(result: LgStreamMtr): string {
  const header = [
    `# MTR (${result.protocol.toUpperCase()} / ${result.family.toUpperCase()}) @ ${result.nodeId}`,
    `# Target: ${result.target} (${result.resolvedIp}) | Rounds: ${result.rounds} | Duration: ${formatDurationMs(result.durationMs)} | ${result.reached ? "Reached" : "Unreachable"}`,
    "Hop  Host                                     ASN            Loss%   Sent   Last      Avg       Best      Wrst      StDev",
  ];

  const rows: string[] = [];
  for (const hop of result.hops) {
    const hopStr = String(hop.ttl).padStart(3, " ");
    const lossStr = formatLossPct(hop.lossPct).padStart(6, " ");
    const sentStr = String(hop.sent).padStart(5, " ");
    const lastStr = formatRttMs(hop.lastMs).padStart(9, " ");
    const avgStr = formatRttMs(hop.avgMs).padStart(9, " ");
    const bestStr = formatRttMs(hop.bestMs).padStart(9, " ");
    const wrstStr = formatRttMs(hop.worstMs).padStart(9, " ");
    const stdevStr = formatRttMs(hop.stdevMs).padStart(9, " ");

    if (hop.hosts.length === 0) {
      rows.push(
        `${hopStr}  ${"???".padEnd(40, " ")} ${"—".padEnd(14, " ")} ${lossStr} ${sentStr} ${lastStr} ${avgStr} ${bestStr} ${wrstStr} ${stdevStr}`,
      );
      continue;
    }

    hop.hosts.forEach((host, idx) => {
      const hostDisplay = host.hostname
        ? `${host.hostname} (${host.ip})`
        : host.ip;
      const geoLabel = formatGeoShort(host.geo);
      const geoSuffix = geoLabel ? ` [${geoLabel}]` : "";
      const asnDisplay =
        host.asn !== undefined && host.asn > 0 ? `AS${host.asn}` : "—";
      const mplsSuffix =
        host.mpls.length > 0
          ? ` [${host.mpls.map((m) => `MPLS Lbl ${m.label}`).join(", ")}]`
          : "";

      if (idx === 0) {
        rows.push(
          `${hopStr}  ${(hostDisplay + geoSuffix + mplsSuffix).padEnd(40, " ")} ${asnDisplay.padEnd(14, " ")} ${lossStr} ${sentStr} ${lastStr} ${avgStr} ${bestStr} ${wrstStr} ${stdevStr}`,
        );
      } else {
        rows.push(
          `     ${(hostDisplay + geoSuffix + mplsSuffix).padEnd(40, " ")} ${asnDisplay.padEnd(14, " ")}`,
        );
      }
    });
  }

  return [...header, ...rows].join("\n");
}

function HostCellContent({
  host,
  showReplies,
}: {
  readonly host: MtrHost;
  readonly showReplies: boolean;
}) {
  const geoLabel = formatGeoShort(host.geo);

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs">
      {host.hostname ? (
        <>
          <span className="font-medium text-foreground">{host.hostname}</span>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {host.ip}
          </span>
        </>
      ) : (
        <span className="font-medium text-foreground tabular-nums">
          {host.ip}
        </span>
      )}

      {showReplies ? (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          ×{host.replies}
        </span>
      ) : null}

      {geoLabel ? (
        <span className="inline-flex items-center gap-1 rounded border border-border/80 bg-muted/45 px-1.5 py-0 font-sans text-[10px] leading-4 text-muted-foreground">
          <MapPin className="size-2.5 shrink-0" aria-hidden="true" />
          <span>{geoLabel}</span>
        </span>
      ) : null}

      {host.mpls.map((item, idx) => (
        <span
          key={`${item.label}-${idx}`}
          title={formatMplsTitle(item)}
          className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-1.5 py-0 font-mono text-[10px] leading-4 text-muted-foreground tabular-nums"
        >
          <Layers className="size-2.5 shrink-0" aria-hidden="true" />
          <span>MPLS Lbl {item.label}</span>
        </span>
      ))}
    </div>
  );
}

function AsnCellContent({
  asn,
  asnOrg,
}: {
  readonly asn: number | undefined;
  readonly asnOrg: string | undefined;
}) {
  const { messages } = useLocale();
  if (asn !== undefined && asn > 0) {
    return (
      <div className="flex items-center gap-1.5">
        <span className="inline-flex shrink-0 items-center rounded border border-border bg-muted/60 px-1.5 py-0 font-mono text-[11px] leading-5 font-medium text-foreground tabular-nums">
          AS{asn}
        </span>
        {asnOrg ? (
          <span
            className="hidden max-w-28 truncate text-[10px] text-muted-foreground xl:inline-block"
            title={asnOrg}
          >
            {asnOrg}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <span className="font-mono text-xs text-muted-foreground">
      {messages.common.noData}
    </span>
  );
}

export function MtrResultView({
  result,
  progressLines,
  nodeTabs,
  activeNodeId,
  onSelectNodeTab,
  highlightedTtl = null,
  onHoverTtl,
  onSelectTtl,
  onClear,
}: MtrResultViewProps) {
  const { messages } = useLocale();
  const [viewMode, setViewMode] = useState<MtrViewMode>("table");

  const plainTableText = useMemo(() => formatMtrPlainText(result), [result]);
  const progressLogText = useMemo(
    () => progressLines.map((line) => line.text).join("\n"),
    [progressLines],
  );

  const hasNodeTabs = nodeTabs !== undefined && nodeTabs.length > 1;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card shadow-2xs">
      {/* Merged Compact Header Bar (Parallel Node Switcher + Summary Metadata + View Controls) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 font-mono text-xs tabular-nums">
          {hasNodeTabs ? (
            <>
              <div
                role="tablist"
                aria-label={messages.lg.nodeLabel}
                className="inline-flex rounded-md border border-border bg-muted/55 p-0.5 font-sans"
              >
                {nodeTabs.map((tab) => {
                  const isActive = tab.nodeId === activeNodeId;
                  return (
                    <button
                      key={tab.nodeId}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => onSelectNodeTab?.(tab.nodeId)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium transition-colors",
                        isActive
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span
                        className={cn("size-1.5 rounded-full", tab.dotClass)}
                        aria-hidden="true"
                      />
                      <span>{tab.nodeName}</span>
                      <span className="font-mono text-[10px] opacity-70 tabular-nums">
                        ({tab.hopCount})
                      </span>
                    </button>
                  );
                })}
              </div>
              <span
                className="hidden h-4 w-px bg-border sm:inline-block"
                aria-hidden="true"
              />
            </>
          ) : null}

          <span className="font-semibold text-foreground">{result.target}</span>
          {result.resolvedIp && result.resolvedIp !== result.target ? (
            <span className="text-muted-foreground">
              → <span className="text-foreground">{result.resolvedIp}</span>
            </span>
          ) : null}

          <Badge
            variant="secondary"
            className="h-5 px-1.5 font-mono text-[10px] uppercase"
          >
            {result.protocol} · {result.family}
          </Badge>

          <span className="text-[11px] text-muted-foreground">
            {result.rounds} {messages.lg.mtrRounds} ·{" "}
            {formatDurationMs(result.durationMs)}
          </span>

          {result.reached ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-sans text-[10px] font-medium leading-none text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              <span>{messages.lg.mtrReached}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-sans text-[10px] font-medium leading-none text-amber-700 dark:text-amber-400">
              <AlertCircle className="size-3" aria-hidden="true" />
              <span>{messages.lg.mtrUnreachable}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            className="inline-flex rounded-md border border-border bg-muted/50 p-0.5 text-xs"
          >
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={cn(
                "cursor-pointer rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors",
                viewMode === "table"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {messages.lg.mtrTableView}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("log")}
              className={cn(
                "cursor-pointer rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors",
                viewMode === "log"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {messages.lg.mtrLogView}
            </button>
          </div>

          {viewMode === "table" || progressLogText.length > 0 ? (
            <CopyButton
              value={viewMode === "table" ? plainTableText : progressLogText}
              ariaLabel={
                viewMode === "table"
                  ? messages.lg.mtrCopyTable
                  : messages.lg.mtrCopyLog
              }
              variant="outline"
              size="icon-xs"
            />
          ) : null}

          {onClear ? (
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              onClick={onClear}
              aria-label={messages.lg.clearOutput}
              title={messages.lg.clearOutput}
              className="text-muted-foreground hover:text-foreground"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {viewMode === "table" ? (
        <div
          tabIndex={0}
          role="region"
          aria-label={messages.lg.toolMtr}
          className="overflow-x-auto"
        >
          {result.hops.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-muted-foreground">
              {messages.lg.mtrNoHops}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/35 hover:bg-muted/35">
                  <TableHead className="h-8 w-10 px-3 text-right text-[11px]">
                    {messages.lg.mtrColHop}
                  </TableHead>
                  <TableHead className="h-8 min-w-52 text-[11px]">
                    {messages.lg.mtrColHost}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-[11px]">
                    {messages.lg.mtrColAsn}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-right text-[11px]">
                    {messages.lg.mtrColLoss}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-right text-[11px]">
                    {messages.lg.mtrColSent}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-right text-[11px]">
                    {messages.lg.mtrColLast}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-right text-[11px]">
                    {messages.lg.mtrColAvg}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-right text-[11px]">
                    {messages.lg.mtrColBest}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap text-right text-[11px]">
                    {messages.lg.mtrColWrst}
                  </TableHead>
                  <TableHead className="h-8 whitespace-nowrap px-3 text-right text-[11px]">
                    {messages.lg.mtrColStdev}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.hops.map((hop) => {
                  const lossClass = getLossColorClass(hop.lossPct);
                  const hasGeo = hop.hosts.some((h) => h.geo !== undefined);
                  const isHighlighted = highlightedTtl === hop.ttl;

                  if (hop.hosts.length === 0) {
                    return (
                      <TableRow key={`hop-${hop.ttl}`}>
                        <TableCell className="px-3 py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {hop.ttl}
                        </TableCell>
                        <TableCell className="py-1.5 font-mono text-xs text-muted-foreground">
                          ???
                        </TableCell>
                        <TableCell className="py-1.5 font-mono text-xs text-muted-foreground">
                          {messages.common.noData}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "py-1.5 text-right font-mono text-xs font-medium tabular-nums",
                            lossClass,
                          )}
                        >
                          {formatLossPct(hop.lossPct)}
                        </TableCell>
                        <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {hop.sent}
                        </TableCell>
                        <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {formatRttMs(hop.lastMs)}
                        </TableCell>
                        <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {formatRttMs(hop.avgMs)}
                        </TableCell>
                        <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {formatRttMs(hop.bestMs)}
                        </TableCell>
                        <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {formatRttMs(hop.worstMs)}
                        </TableCell>
                        <TableCell className="px-3 py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                          {formatRttMs(hop.stdevMs)}
                        </TableCell>
                      </TableRow>
                    );
                  }

                  const isMultiHost = hop.hosts.length > 1;

                  return (
                    <Fragment key={`hop-${hop.ttl}`}>
                      {hop.hosts.map((host, idx) => {
                        const isPrimaryRow = idx === 0;
                        return (
                          <TableRow
                            key={`hop-${hop.ttl}-${host.ip}-${idx}`}
                            tabIndex={hasGeo ? 0 : undefined}
                            onMouseEnter={
                              hasGeo ? () => onHoverTtl?.(hop.ttl) : undefined
                            }
                            onMouseLeave={
                              hasGeo ? () => onHoverTtl?.(null) : undefined
                            }
                            onClick={
                              hasGeo ? () => onSelectTtl?.(hop.ttl) : undefined
                            }
                            onKeyDown={
                              hasGeo
                                ? (
                                    event: KeyboardEvent<HTMLTableRowElement>,
                                  ) => {
                                    if (
                                      event.key === "Enter" ||
                                      event.key === " "
                                    ) {
                                      event.preventDefault();
                                      onSelectTtl?.(hop.ttl);
                                    }
                                  }
                                : undefined
                            }
                            className={cn(
                              hasGeo &&
                                "cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60",
                              !isPrimaryRow &&
                                "border-t-0 bg-muted/15 hover:bg-muted/25",
                              isHighlighted &&
                                "bg-sky-500/10 hover:bg-sky-500/12 dark:bg-cyan-400/10 dark:hover:bg-cyan-400/14",
                            )}
                          >
                            <TableCell
                              className={cn(
                                "px-3 py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums",
                                isHighlighted &&
                                  isPrimaryRow &&
                                  "border-l-2 border-l-sky-500 font-semibold text-foreground dark:border-l-cyan-400",
                              )}
                            >
                              {isPrimaryRow ? (
                                hop.ttl
                              ) : (
                                <CornerDownRight
                                  className="ml-auto size-3 text-muted-foreground/60"
                                  aria-hidden="true"
                                />
                              )}
                            </TableCell>
                            <TableCell className="py-1.5">
                              <HostCellContent
                                host={host}
                                showReplies={isMultiHost}
                              />
                            </TableCell>
                            <TableCell className="py-1.5">
                              <AsnCellContent
                                asn={host.asn}
                                asnOrg={host.asnOrg}
                              />
                            </TableCell>
                            <TableCell
                              className={cn(
                                "py-1.5 text-right font-mono text-xs font-medium tabular-nums",
                                isPrimaryRow
                                  ? lossClass
                                  : "text-muted-foreground",
                              )}
                            >
                              {isPrimaryRow ? formatLossPct(hop.lossPct) : ""}
                            </TableCell>
                            <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {isPrimaryRow ? hop.sent : ""}
                            </TableCell>
                            <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {isPrimaryRow ? formatRttMs(hop.lastMs) : ""}
                            </TableCell>
                            <TableCell className="py-1.5 text-right font-mono text-xs font-medium text-foreground tabular-nums">
                              {isPrimaryRow ? formatRttMs(hop.avgMs) : ""}
                            </TableCell>
                            <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {isPrimaryRow
                                ? formatRttMs(hop.bestMs)
                                : host.bestMs !== undefined
                                  ? formatRttMs(host.bestMs)
                                  : ""}
                            </TableCell>
                            <TableCell className="py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {isPrimaryRow ? formatRttMs(hop.worstMs) : ""}
                            </TableCell>
                            <TableCell className="px-3 py-1.5 text-right font-mono text-xs text-muted-foreground tabular-nums">
                              {isPrimaryRow ? formatRttMs(hop.stdevMs) : ""}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      ) : (
        <div className="terminal-surface">
          <div
            tabIndex={0}
            className="max-h-80 overflow-auto p-3.5 font-mono text-xs leading-relaxed"
          >
            {progressLines.length === 0 ? (
              <div className="py-6 text-center text-zinc-500">
                {messages.lg.mtrNoLog}
              </div>
            ) : (
              <div className="space-y-0.5">
                {progressLines.map((line) => (
                  <div
                    key={line.seq}
                    className="flex gap-3 whitespace-pre-wrap break-all"
                  >
                    <span className="w-6 shrink-0 select-none text-right text-zinc-600 tabular-nums">
                      {line.seq}
                    </span>
                    <span className="text-zinc-100">{line.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
