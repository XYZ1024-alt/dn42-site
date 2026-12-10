import { describe, expect, it } from "vitest";
import {
  formatCount,
  formatDateTime,
  formatDurationMs,
  formatLatency,
  formatLossPct,
  formatRttMs,
  formatTimestamp,
  formatUptime,
} from "./format";

describe("formatCount", () => {
  it("formats numbers using locale grouping", () => {
    expect(formatCount(12345, "en-US")).toBe("12,345");
    expect(formatCount(0, "zh-CN")).toBe("0");
  });
});

describe("formatUptime", () => {
  it("returns em-dash for non-positive or non-finite values", () => {
    expect(formatUptime(0, "en-US")).toBe("—");
    expect(formatUptime(-10, "en-US")).toBe("—");
    expect(formatUptime(Number.NaN, "en-US")).toBe("—");
    expect(formatUptime(Number.POSITIVE_INFINITY, "en-US")).toBe("—");
  });

  it("formats minutes, hours, and days per locale", () => {
    expect(formatUptime(30, "en-US")).toBe("1m");
    expect(formatUptime(3660, "en-US")).toBe("1h 1m");
    expect(formatUptime(90_000, "en-US")).toBe("1d 1h");
    expect(formatUptime(90_000, "zh-CN")).toBe("1天 1小时");
    expect(formatUptime(7_500, "ja-JP")).toBe("2時間 5分");
  });
});

describe("formatTimestamp and formatDateTime", () => {
  it("handles empty and invalid date strings safely", () => {
    expect(formatTimestamp("", "en-US")).toBe("—");
    expect(formatTimestamp("not-a-date", "en-US")).toBe("not-a-date");
    expect(formatDateTime("", "zh-CN")).toBe("—");
    expect(formatDateTime("invalid-iso", "zh-CN")).toBe("invalid-iso");
  });

  it("formats valid ISO timestamps consistently with Intl.DateTimeFormat", () => {
    const iso = "2026-04-01T15:30:45Z";
    const expectedTime = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
    expect(formatTimestamp(iso, "en-US")).toBe(expectedTime);

    const expectedDateTimeEn = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
    expect(formatDateTime(iso, "en-US")).toBe(expectedDateTimeEn);

    const expectedDateTimeZh = new Intl.DateTimeFormat("zh-CN", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
    expect(formatDateTime(iso, "zh-CN")).toBe(expectedDateTimeZh);
  });
});

describe("formatLatency, formatDurationMs, formatRttMs, formatLossPct", () => {
  it("formats latency values and rejects invalid inputs", () => {
    expect(formatLatency(14.6)).toBe("15 ms");
    expect(formatLatency(0)).toBe("0 ms");
    expect(formatLatency(-1)).toBe("—");
    expect(formatLatency(Number.NaN)).toBe("—");
  });

  it("formats duration in ms or seconds", () => {
    expect(formatDurationMs(-5)).toBe("0 ms");
    expect(formatDurationMs(245.4)).toBe("245 ms");
    expect(formatDurationMs(1250)).toBe("1.25 s");
  });

  it("formats RTT values with one decimal place", () => {
    expect(formatRttMs(undefined)).toBe("—");
    expect(formatRttMs(-2)).toBe("—");
    expect(formatRttMs(Number.NaN)).toBe("—");
    expect(formatRttMs(3.456)).toBe("3.5 ms");
  });

  it("formats packet loss percentages safely", () => {
    expect(formatLossPct(-1)).toBe("0.0%");
    expect(formatLossPct(Number.NaN)).toBe("0.0%");
    expect(formatLossPct(0)).toBe("0.0%");
    expect(formatLossPct(12.34)).toBe("12.3%");
  });
});
