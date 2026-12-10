import type { Locale } from "@/i18n/types";

interface UptimeUnits {
  readonly d: string;
  readonly h: string;
  readonly m: string;
}

const UPTIME_UNITS: Record<Locale, UptimeUnits> = {
  "en-US": { d: "d", h: "h", m: "m" },
  "zh-CN": { d: "天", h: "小时", m: "分" },
  "zh-TW": { d: "天", h: "小時", m: "分" },
  "zh-HK": { d: "日", h: "小時", m: "分" },
  "ja-JP": { d: "日", h: "時間", m: "分" },
  "ko-KR": { d: "일", h: "시간", m: "분" },
  "ru-RU": { d: "д", h: "ч", m: "м" },
  "fr-FR": { d: "j", h: "h", m: "min" },
  "pt-BR": { d: "d", h: "h", m: "min" },
};

export function formatCount(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatUptime(seconds: number, locale: Locale): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "—";
  }
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const units = UPTIME_UNITS[locale];

  if (days > 0) {
    return `${days}${units.d} ${hours}${units.h}`;
  }
  if (hours > 0) {
    return `${hours}${units.h} ${minutes}${units.m}`;
  }
  return `${Math.max(1, minutes)}${units.m}`;
}

export function formatTimestamp(iso: string, locale: Locale): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(locale, {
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
  return new Intl.DateTimeFormat(locale, {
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
