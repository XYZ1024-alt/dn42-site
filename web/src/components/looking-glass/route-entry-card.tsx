import { ArrowRight, CheckCircle2 } from "lucide-react";
import type { RouteEntry } from "@/api/schemas";
import { Badge } from "@/components/ui/badge";
import { useLocale } from "@/context/use-locale";
import { cn } from "@/lib/utils";

interface RouteEntryCardProps {
  readonly entry: RouteEntry;
}

export function RouteEntryCard({ entry }: RouteEntryCardProps) {
  const { messages } = useLocale();
  const hasCommunities =
    entry.communities.length > 0 || entry.largeCommunities.length > 0;

  return (
    <div
      className={cn(
        "rounded-lg border p-4 transition-colors",
        entry.primary
          ? "border-emerald-500/35 bg-emerald-500/[0.04] dark:bg-emerald-500/[0.06]"
          : "border-border bg-card",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {entry.primary ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3" aria-hidden="true" />
              {messages.lg.primaryBadge}
            </span>
          ) : null}
          <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
            {entry.prefix}
          </span>
          <Badge variant="outline" className="font-mono text-[11px]">
            {entry.protocol}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
          <span>
            {messages.lg.prefShort} {entry.preference}
          </span>
          {entry.localPref > 0 ? (
            <span>
              {messages.lg.localPrefShort} {entry.localPref}
            </span>
          ) : null}
          {entry.med > 0 ? (
            <span>
              {messages.lg.medShort} {entry.med}
            </span>
          ) : null}
          {entry.origin ? (
            <span>
              {messages.lg.originShort} {entry.origin}
            </span>
          ) : null}
          {entry.age ? (
            <span>
              {messages.lg.ageLabel} {entry.age}
            </span>
          ) : null}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border/70 pt-3 md:grid-cols-2">
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">
            {messages.lg.colNextHop}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-foreground tabular-nums">
            {entry.via ? (
              <span>
                <span className="text-muted-foreground">
                  {messages.lg.viaLabel}{" "}
                </span>
                {entry.via}
              </span>
            ) : null}
            {entry.interface ? (
              <span>
                <span className="text-muted-foreground">
                  {messages.lg.interfaceLabel}{" "}
                </span>
                {entry.interface}
              </span>
            ) : null}
            {entry.from ? (
              <span className="text-muted-foreground">from {entry.from}</span>
            ) : null}
            {!entry.via && !entry.interface && !entry.from ? (
              <span className="text-muted-foreground">
                {messages.common.noData}
              </span>
            ) : null}
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-[11px] font-medium text-muted-foreground">
            {messages.lg.colAsPath}
          </div>
          {entry.asPath.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {entry.asPath.map((asn, idx) => (
                <span
                  key={`${asn}-${idx}`}
                  className="inline-flex items-center gap-1"
                >
                  <span className="rounded border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground tabular-nums">
                    AS{asn}
                  </span>
                  {idx < entry.asPath.length - 1 ? (
                    <ArrowRight
                      className="size-3 text-muted-foreground"
                      aria-hidden="true"
                    />
                  ) : null}
                </span>
              ))}
            </div>
          ) : (
            <span className="font-mono text-xs text-muted-foreground">
              {messages.common.noData}
            </span>
          )}
        </div>
      </div>

      {hasCommunities ? (
        <div className="mt-3 space-y-1 border-t border-border/70 pt-2.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            {messages.lg.colCommunities}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {entry.communities.map((comm) => (
              <span
                key={`c-${comm}`}
                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                {comm}
              </span>
            ))}
            {entry.largeCommunities.map((comm) => (
              <span
                key={`lc-${comm}`}
                className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums"
              >
                {comm}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
