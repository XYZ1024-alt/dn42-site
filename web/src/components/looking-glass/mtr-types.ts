import type { ApiClientError } from "@/api/client";
import type {
  LgStreamDone,
  LgStreamLine,
  LgStreamMeta,
  LgStreamMtr,
  LgStreamProgress,
} from "@/api/schemas";

export type StreamPhase = "idle" | "running" | "completed" | "stopped" | "failed";

export interface MtrNodeRunState {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly nodeRegion: string;
  readonly target: string;
  readonly phase: StreamPhase;
  readonly meta: LgStreamMeta | null;
  readonly progress: LgStreamProgress | null;
  readonly lines: readonly LgStreamLine[];
  readonly result: LgStreamMtr | null;
  readonly done: LgStreamDone | null;
  readonly error: ApiClientError | null;
  readonly startedAtMs: number;
  readonly elapsedMs: number;
}

export interface HighlightedHopRef {
  readonly nodeId: string;
  readonly ttl: number;
}

export interface RoutePalette {
  readonly darkHex: string;
  readonly lightHex: string;
  readonly dotClass: string;
  readonly pillActiveClass: string;
  readonly barClass: string;
}

const ROUTE_PALETTES: readonly RoutePalette[] = [
  {
    darkHex: "#22d3ee",
    lightHex: "#0284c7",
    dotClass: "bg-sky-500 dark:bg-cyan-400",
    pillActiveClass:
      "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:border-cyan-400/40 dark:bg-cyan-400/12 dark:text-cyan-300",
    barClass: "bg-gradient-to-r from-sky-500 to-cyan-400",
  },
  {
    darkHex: "#f59e0b",
    lightHex: "#d97706",
    dotClass: "bg-amber-500 dark:bg-amber-400",
    pillActiveClass:
      "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/40 dark:bg-amber-400/12 dark:text-amber-300",
    barClass: "bg-gradient-to-r from-amber-500 to-amber-300",
  },
  {
    darkHex: "#a78bfa",
    lightHex: "#7c3aed",
    dotClass: "bg-violet-500 dark:bg-violet-400",
    pillActiveClass:
      "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:border-violet-400/40 dark:bg-violet-400/12 dark:text-violet-300",
    barClass: "bg-gradient-to-r from-violet-500 to-violet-300",
  },
];

export function getRoutePalette(index: number): RoutePalette {
  const safeIndex = ((index % ROUTE_PALETTES.length) + ROUTE_PALETTES.length) % ROUTE_PALETTES.length;
  return ROUTE_PALETTES[safeIndex] ?? ROUTE_PALETTES[0];
}
