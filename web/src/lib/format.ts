import type { Locale } from "@/i18n/types";

export function formatCount(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === "zh-CN" ? "zh-CN" : "en-US").format(value);
}

export function formatUptime(seconds: number, locale: Locale): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "—";
  }
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);

  if (locale === "zh-CN") {
    if (days > 0) {
      return `${days}天 ${hours}小时`;
    }
    if (hours > 0) {
      return `${hours}小时 ${minutes}分`;
    }
    return `${Math.max(1, minutes)}分`;
  }

  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${Math.max(1, minutes)}m`;
}

export function formatTimestamp(iso: string, locale: Locale): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatDateTime(iso: string, locale: Locale): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  return `${Math.round(ms)} ms`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return "0 ms";
  }
  if (ms >= 1_000) {
    return `${(ms / 1_000).toFixed(2)} s`;
  }
  return `${Math.round(ms)} ms`;
}

export function formatRttMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  return `${ms.toFixed(1)} ms`;
}

export function formatLossPct(pct: number): string {
  if (!Number.isFinite(pct) || pct < 0) {
    return "0.0%";
  }
  return `${pct.toFixed(1)}%`;
}
