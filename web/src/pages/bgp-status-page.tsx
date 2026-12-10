import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "wouter";
import {
  AlertTriangle,
  ArrowRightLeft,
  Clock,
  RefreshCw,
  Search,
  ServerCrash,
  X,
} from "lucide-react";
import {
  fetchFreshNetworkStatus,
  useNetworkStatus,
  type ApiClientError,
} from "@/api/client";
import type {
  EbgpPeer,
  IbgpPeer,
  NodeStatus,
  PeerState,
} from "@/api/schemas";
import { NodeHealthPill, PeerStatePill } from "@/components/common/status-pill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLocale } from "@/context/use-locale";
import {
  formatCount,
  formatDateTime,
  formatLatency,
  formatTimestamp,
  formatUptime,
} from "@/lib/format";
import { cn } from "@/lib/utils";

interface EbgpRow {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly peer: EbgpPeer;
}

interface IbgpRow {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly peer: IbgpPeer;
}

type StateFilter = "all" | PeerState;

const PEER_FILTER_OPTIONS: readonly PeerState[] = [
  "established",
  "active",
  "connect",
  "idle",
  "down",
];

const API_CLIENT_ERROR_CODES: readonly ApiClientError["code"][] = [
  "INVALID_TARGET",
  "TARGET_NOT_ALLOWED",
  "RATE_LIMITED",
  "NODE_OFFLINE",
  "UPSTREAM_ERROR",
  "NETWORK_ERROR",
  "VALIDATION_ERROR",
];

function NodeRuntimeSummary({ node }: { readonly node: NodeStatus }) {
  const { locale, messages } = useLocale();

  return (
    <div className="space-y-3">
      {node.status === "offline" || node.status === "degraded" ? (
        <div
          role="alert"
          className={cn(
            "flex flex-wrap items-center gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium",
            node.status === "offline"
              ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
              : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
          )}
        >
          {node.status === "offline" ? (
            <ServerCrash className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          )}
          <span>
            {node.status === "offline"
              ? messages.status.nodeOfflineNotice
              : messages.status.nodeDegradedNotice}
          </span>
          {node.error ? (
            <span className="font-mono opacity-85">— {node.error}</span>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3 lg:grid-cols-6">
        <div className="bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">
            {messages.status.birdVersion}
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">
            {node.birdVersion || messages.common.noData}
          </div>
        </div>

        <div className="bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">
            {messages.status.routerId}
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">
            {node.routerId || messages.common.noData}
          </div>
        </div>

        <div className="bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">
            {messages.status.uptime}
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">
            {formatUptime(node.uptimeSeconds, locale)}
          </div>
        </div>

        <div className="bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">
            {messages.status.roaRecords}
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">
            {formatCount(node.roa.v4Count, locale)} /{" "}
            {formatCount(node.roa.v6Count, locale)}
          </div>
        </div>

        <div className="bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">
            {messages.status.latency}
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold text-foreground tabular-nums">
            {node.status === "offline"
              ? messages.common.noData
              : formatLatency(node.latencyMs)}
          </div>
        </div>

        <div className="bg-card px-3.5 py-2.5">
          <div className="text-[11px] text-muted-foreground">
            {messages.status.lastReconfig}
          </div>
          <div
            className="mt-0.5 truncate font-mono text-xs font-semibold text-foreground tabular-nums"
            title={node.lastReconfig || undefined}
          >
            {node.lastReconfig
              ? formatDateTime(node.lastReconfig, locale)
              : messages.common.noData}
          </div>
        </div>
      </div>
    </div>
  );
}

export function BgpStatusPage() {
  const { locale, messages } = useLocale();
  const {
    data: status,
    error,
    isLoading,
    isValidating,
    mutate: refreshStatus,
  } = useNetworkStatus();
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [refreshFailure, setRefreshFailure] = useState<{
    readonly error: ApiClientError;
    readonly atUpdatedAt: string | undefined;
  } | null>(null);

  const selectedNodeId = searchParams.get("node") ?? "all";

  const handleSelectNodeId = useCallback(
    (nodeId: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nodeId === "all") {
            next.delete("node");
          } else {
            next.set("node", nodeId);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const handleRefresh = useCallback(async () => {
    setIsManualRefreshing(true);
    setRefreshFailure(null);
    const snapshotUpdatedAt = status?.updatedAt;
    try {
      await refreshStatus(fetchFreshNetworkStatus(), { revalidate: false });
    } catch (cause) {
      let nextError: ApiClientError = {
        code: "NETWORK_ERROR",
        message:
          cause instanceof Error ? cause.message : messages.status.loadError,
      };
      if (
        typeof cause === "object" &&
        cause !== null &&
        "code" in cause &&
        "message" in cause &&
        typeof cause.code === "string" &&
        typeof cause.message === "string"
      ) {
        const matchedCode = API_CLIENT_ERROR_CODES.find(
          (code) => code === cause.code,
        );
        if (matchedCode) {
          const retryAfterSec =
            "retryAfterSec" in cause && typeof cause.retryAfterSec === "number"
              ? cause.retryAfterSec
              : undefined;
          nextError = {
            code: matchedCode,
            message: cause.message,
            ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
          };
        }
      }
      setRefreshFailure({
        error: nextError,
        atUpdatedAt: snapshotUpdatedAt,
      });
    } finally {
      setIsManualRefreshing(false);
    }
  }, [messages.status.loadError, refreshStatus, status?.updatedAt]);

  const isRefreshing = isValidating || isManualRefreshing;
  const activeRefreshError =
    refreshFailure && refreshFailure.atUpdatedAt === status?.updatedAt
      ? refreshFailure.error
      : null;
  const displayedError = activeRefreshError ?? (!status ? error : undefined);

  const nodes = useMemo(() => status?.nodes ?? [], [status]);

  const effectiveNodeId =
    selectedNodeId === "all" || nodes.some((n) => n.id === selectedNodeId)
      ? selectedNodeId
      : "all";

  const activeNode = useMemo(
    () =>
      effectiveNodeId === "all"
        ? undefined
        : nodes.find((n) => n.id === effectiveNodeId),
    [effectiveNodeId, nodes],
  );

  const allEbgpRows = useMemo<readonly EbgpRow[]>(() => {
    const scope = activeNode ? [activeNode] : nodes;
    return scope.flatMap((node) =>
      node.ebgpPeers.map((peer) => ({
        nodeId: node.id,
        nodeName: node.name,
        peer,
      })),
    );
  }, [activeNode, nodes]);

  const filteredEbgpRows = useMemo<readonly EbgpRow[]>(() => {
    const needle = searchQuery.trim().toLowerCase();
    return allEbgpRows.filter((row) => {
      if (stateFilter !== "all" && row.peer.state !== stateFilter) {
        return false;
      }
      if (!needle) {
        return true;
      }
      const asnText = `as${row.peer.asn}`;
      return (
        row.peer.name.toLowerCase().includes(needle) ||
        asnText.includes(needle) ||
        String(row.peer.asn).includes(needle) ||
        row.nodeName.toLowerCase().includes(needle)
      );
    });
  }, [allEbgpRows, searchQuery, stateFilter]);

  const ibgpRows = useMemo<readonly IbgpRow[]>(() => {
    const scope = activeNode ? [activeNode] : nodes;
    return scope.flatMap((node) =>
      node.ibgpPeers.map((peer) => ({
        nodeId: node.id,
        nodeName: node.name,
        peer,
      })),
    );
  }, [activeNode, nodes]);

  const hasFilters = searchQuery.trim().length > 0 || stateFilter !== "all";

  const handleStateFilterChange = (value: string) => {
    if (
      value === "all" ||
      value === "established" ||
      value === "active" ||
      value === "connect" ||
      value === "idle" ||
      value === "down"
    ) {
      setStateFilter(value);
    }
  };

  return (
    <section
      aria-labelledby="status-heading"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h1
          id="status-heading"
          className="text-2xl font-semibold tracking-tight text-foreground"
        >
          {messages.status.title}
        </h1>

        <div className="flex items-center gap-2.5">
          {status?.updatedAt ? (
            <span
              className="inline-flex items-center gap-1.5 font-mono text-xs text-muted-foreground tabular-nums"
              title={status.updatedAt}
            >
              <Clock className="size-3.5" aria-hidden="true" />
              <span>
                {messages.common.updatedAt}{" "}
                {formatTimestamp(status.updatedAt, locale)}
              </span>
            </span>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void handleRefresh();
            }}
            disabled={isRefreshing}
          >
            <RefreshCw
              className={cn("size-3.5", isRefreshing && "animate-spin")}
              aria-hidden="true"
            />
            <span>
              {isRefreshing ? messages.common.refreshing : messages.common.refresh}
            </span>
          </Button>
        </div>
      </div>

      {displayedError ? (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {activeRefreshError
                ? messages.errors[activeRefreshError.code]
                : messages.status.loadError}
              {displayedError.retryAfterSec !== undefined
                ? ` (${displayedError.retryAfterSec}s)`
                : ""}
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isRefreshing}
            onClick={() => {
              void handleRefresh();
            }}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {messages.common.retry}
          </Button>
        </div>
      ) : null}

      {/* Node Selector Tabs */}
      <div className="mt-5 space-y-5">
        {isLoading && !status ? (
          <Skeleton className="h-9 w-80 rounded-lg" />
        ) : (
          <Tabs
            value={effectiveNodeId}
            onValueChange={handleSelectNodeId}
            className="gap-4"
          >
            <TabsList className="h-auto flex-wrap justify-start gap-1 p-1">
              <TabsTrigger value="all" className="gap-1.5 px-3 py-1.5 text-xs">
                <span>{messages.common.allNodes}</span>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  ({nodes.length})
                </span>
              </TabsTrigger>
              {nodes.map((node) => (
                <TabsTrigger
                  key={node.id}
                  value={node.id}
                  className="gap-2 px-3 py-1.5 text-xs"
                >
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      node.status === "online"
                        ? "bg-emerald-500"
                        : node.status === "degraded"
                          ? "bg-amber-500"
                          : "bg-rose-500",
                    )}
                    aria-hidden="true"
                  />
                  <span>{node.name}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}

        {/* Per-node Runtime Bar or Multi-node Health Alert */}
        {activeNode ? (
          <NodeRuntimeSummary node={activeNode} />
        ) : (
          nodes
            .filter((n) => n.status !== "online")
            .map((node) => (
              <div
                key={node.id}
                role="alert"
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium",
                  node.status === "offline"
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="font-semibold">{node.name}</span>
                  <span>
                    {node.status === "offline"
                      ? messages.status.nodeOfflineNotice
                      : messages.status.nodeDegradedNotice}
                  </span>
                  {node.error ? (
                    <span className="font-mono opacity-85">— {node.error}</span>
                  ) : null}
                </div>
                <NodeHealthPill status={node.status} />
              </div>
            ))
        )}

        {/* eBGP Peers Table */}
        <div className="space-y-3">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                {messages.status.ebgpTitle}
              </h3>
              <span className="rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                {filteredEbgpRows.length}/{allEbgpRows.length}
              </span>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative w-full sm:w-64">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={messages.status.searchPlaceholder}
                  aria-label={messages.status.searchPlaceholder}
                  className="h-8 pl-8 pr-8 text-xs"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label={messages.status.clearFilters}
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </div>

              <Select
                value={stateFilter}
                onValueChange={handleStateFilterChange}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full text-xs sm:w-36"
                  aria-label={messages.status.colState}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {messages.status.stateFilterAll}
                  </SelectItem>
                  {PEER_FILTER_OPTIONS.map((state) => (
                    <SelectItem key={state} value={state}>
                      {messages.peerStates[state]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-label={messages.status.ebgpTitle}
            className="overflow-hidden rounded-lg border border-border bg-card shadow-2xs"
          >
            {isLoading && !status ? (
              <div className="space-y-2 p-4">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            ) : filteredEbgpRows.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center text-sm text-muted-foreground">
                <span>
                  {hasFilters
                    ? messages.status.noMatchingPeers
                    : messages.status.noEbgpPeers}
                </span>
                {hasFilters ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setSearchQuery("");
                      setStateFilter("all");
                    }}
                  >
                    {messages.status.clearFilters}
                  </Button>
                ) : null}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/35 hover:bg-muted/35">
                    <TableHead className="px-4 text-xs">
                      {messages.status.colPeer}
                    </TableHead>
                    {effectiveNodeId === "all" ? (
                      <TableHead className="text-xs">
                        {messages.status.colNode}
                      </TableHead>
                    ) : null}
                    <TableHead className="text-xs">
                      {messages.status.colAsn}
                    </TableHead>
                    <TableHead className="text-xs">
                      {messages.status.colState}
                    </TableHead>
                    <TableHead className="text-xs">
                      {messages.status.colSince}
                    </TableHead>
                    <TableHead className="text-right text-xs">
                      {messages.status.colIpv4}
                    </TableHead>
                    <TableHead className="px-4 text-right text-xs">
                      {messages.status.colIpv6}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEbgpRows.map((row) => (
                    <TableRow key={`${row.nodeId}-${row.peer.name}`}>
                      <TableCell className="px-4 font-mono text-xs font-medium text-foreground">
                        {row.peer.name}
                      </TableCell>
                      {effectiveNodeId === "all" ? (
                        <TableCell>
                          <Badge
                            variant="secondary"
                            className="font-mono text-[11px] font-normal"
                          >
                            {row.nodeName}
                          </Badge>
                        </TableCell>
                      ) : null}
                      <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                        AS{row.peer.asn}
                      </TableCell>
                      <TableCell>
                        <PeerStatePill state={row.peer.state} />
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                        <div title={row.peer.since || undefined}>
                          {row.peer.since
                            ? formatDateTime(row.peer.since, locale)
                            : messages.common.noData}
                        </div>
                        {row.peer.info &&
                        row.peer.info.toLowerCase() !== row.peer.state ? (
                          <div className="max-w-44 truncate text-[11px] opacity-75">
                            {row.peer.info}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right font-mono text-xs tabular-nums">
                        <span className="text-foreground">
                          {formatCount(row.peer.ipv4Imported, locale)}
                        </span>
                        <span className="mx-1 text-muted-foreground">/</span>
                        <span className="text-muted-foreground">
                          {formatCount(row.peer.ipv4Exported, locale)}
                        </span>
                      </TableCell>
                      <TableCell className="px-4 text-right font-mono text-xs tabular-nums">
                        <span className="text-foreground">
                          {formatCount(row.peer.ipv6Imported, locale)}
                        </span>
                        <span className="mx-1 text-muted-foreground">/</span>
                        <span className="text-muted-foreground">
                          {formatCount(row.peer.ipv6Exported, locale)}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </div>

        {/* iBGP Internal Backbone */}
        <div className="space-y-3 pt-1">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              {messages.status.ibgpTitle}
            </h3>
            <span className="rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
              {ibgpRows.length}
            </span>
          </div>

          {isLoading && !status ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Skeleton className="h-24 rounded-lg" />
              <Skeleton className="h-24 rounded-lg" />
            </div>
          ) : ibgpRows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
              {messages.status.noIbgpPeers}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {ibgpRows.map((row) => (
                <Card
                  key={`${row.nodeId}-${row.peer.name}`}
                  className="gap-0 py-0 shadow-2xs"
                >
                  <CardContent className="space-y-2.5 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-mono text-xs font-semibold text-foreground">
                          {row.nodeId}
                        </span>
                        <ArrowRightLeft
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span className="truncate font-mono text-xs font-semibold text-foreground">
                          {row.peer.peerNodeId || row.peer.name}
                        </span>
                      </div>
                      <PeerStatePill state={row.peer.state} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 font-mono text-xs text-muted-foreground tabular-nums">
                      <span className="truncate">{row.peer.name}</span>
                      <span title={row.peer.since || undefined}>
                        {row.peer.since
                          ? formatDateTime(row.peer.since, locale)
                          : messages.common.noData}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 font-mono text-xs tabular-nums">
                      <div className="rounded-md bg-muted/50 px-2.5 py-1.5">
                        <span className="text-muted-foreground">IPv4 </span>
                        <span className="text-foreground">
                          {formatCount(row.peer.ipv4Imported, locale)}
                        </span>
                        <span className="text-muted-foreground"> / </span>
                        <span className="text-muted-foreground">
                          {formatCount(row.peer.ipv4Exported, locale)}
                        </span>
                      </div>
                      <div className="rounded-md bg-muted/50 px-2.5 py-1.5">
                        <span className="text-muted-foreground">IPv6 </span>
                        <span className="text-foreground">
                          {formatCount(row.peer.ipv6Imported, locale)}
                        </span>
                        <span className="text-muted-foreground"> / </span>
                        <span className="text-muted-foreground">
                          {formatCount(row.peer.ipv6Exported, locale)}
                        </span>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
