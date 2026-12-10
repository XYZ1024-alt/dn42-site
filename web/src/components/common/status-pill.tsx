import type { NodeHealth, PeerState } from "@/api/schemas";
import { useLocale } from "@/context/use-locale";
import { cn } from "@/lib/utils";

const HEALTH_STYLES: Record<NodeHealth, { dot: string; pill: string }> = {
  online: {
    dot: "bg-emerald-500",
    pill: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  },
  degraded: {
    dot: "bg-amber-500",
    pill: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  },
  offline: {
    dot: "bg-rose-500",
    pill: "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400",
  },
};

const PEER_STATE_STYLES: Record<PeerState, { dot: string; pill: string }> = {
  established: {
    dot: "bg-emerald-500",
    pill: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  },
  active: {
    dot: "bg-amber-500",
    pill: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  },
  connect: {
    dot: "bg-amber-500",
    pill: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  },
  idle: {
    dot: "bg-zinc-400 dark:bg-zinc-500",
    pill: "border-border bg-muted/60 text-muted-foreground",
  },
  down: {
    dot: "bg-rose-500",
    pill: "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-400",
  },
  unknown: {
    dot: "bg-zinc-400 dark:bg-zinc-500",
    pill: "border-border bg-muted/60 text-muted-foreground",
  },
};

export function NodeHealthPill({
  status,
  className,
}: {
  readonly status: NodeHealth;
  readonly className?: string;
}) {
  const { messages } = useLocale();
  const style = HEALTH_STYLES[status];

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium leading-none",
        style.pill,
        className,
      )}
    >
      <span
        className={cn("size-1.5 rounded-full", style.dot)}
        aria-hidden="true"
      />
      <span>{messages.health[status]}</span>
    </span>
  );
}

export function PeerStatePill({
  state,
  className,
}: {
  readonly state: PeerState;
  readonly className?: string;
}) {
  const { messages } = useLocale();
  const style = PEER_STATE_STYLES[state];

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium leading-none whitespace-nowrap",
        style.pill,
        className,
      )}
    >
      <span
        className={cn("size-1.5 rounded-full", style.dot)}
        aria-hidden="true"
      />
      <span>{messages.peerStates[state]}</span>
    </span>
  );
}
