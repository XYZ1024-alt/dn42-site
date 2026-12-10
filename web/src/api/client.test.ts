import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchFreshNetworkStatus,
  queryLgRoute,
  streamLgCommand,
  type ApiClientError,
} from "./client";
import type {
  LgStreamDone,
  LgStreamLine,
  LgStreamMeta,
  LgStreamMtr,
  LgStreamProgress,
} from "./schemas";

function createSseResponse(
  chunks: readonly string[],
  init?: ResponseInit,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
    ...init,
  });
}

function createSampleStatusPayload() {
  return {
    updatedAt: "2026-04-01T12:00:00Z",
    summary: {
      totalNodes: 1,
      onlineNodes: 1,
      totalEbgpPeers: 2,
      establishedEbgpPeers: 2,
      totalIpv4Routes: 1000,
      totalIpv6Routes: 800,
    },
    nodes: [
      {
        id: "hk",
        name: "Hong Kong",
        region: "APAC",
        countryCode: "HK",
        role: "primary",
        status: "online",
        error: "",
        latencyMs: 12,
        birdVersion: "2.15",
        routerId: "172.20.17.65",
        uptimeSeconds: 86400,
        lastReconfig: "2026-04-01T10:00:00Z",
        roa: { v4Count: 500, v6Count: 400, updatedAt: "2026-04-01T11:00:00Z" },
        routes: { ipv4: 1000, ipv6: 800 },
        ebgpPeers: [],
        ibgpPeers: [],
      },
    ],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("queryLgRoute", () => {
  it("rejects empty targets locally without invoking fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await queryLgRoute({
      nodeId: "hk",
      target: "   ",
      detail: false,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_TARGET");
    }
  });

  it("parses valid route response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          nodeId: "hk",
          target: "172.20.0.53",
          family: "ipv4",
          resolvedIp: "172.20.0.53",
          queriedAt: "2026-04-01T12:00:00Z",
          routes: [],
          raw: "BIRD 2.15 ready.",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await queryLgRoute({
      nodeId: "hk",
      target: " 172.20.0.53 ",
      detail: true,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.resolvedIp).toBe("172.20.0.53");
      expect(result.data.routes).toEqual([]);
    }
  });

  it("parses 429 Retry-After integer seconds into ApiClientError.retryAfterSec", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "RATE_LIMITED",
            message: "Rate limit exceeded",
          },
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "15",
          },
        },
      ),
    );

    const result = await queryLgRoute({
      nodeId: "hk",
      target: "172.20.0.53",
      detail: false,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "RATE_LIMITED",
        message: "Rate limit exceeded",
        status: 429,
        retryAfterSec: 15,
      },
    });
  });

  it("parses 429 Retry-After HTTP-date header and handles non-JSON error body", async () => {
    const futureDate = new Date(Date.now() + 25_000).toUTCString();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Too Many Requests", {
        status: 429,
        headers: { "Retry-After": futureDate },
      }),
    );

    const result = await queryLgRoute({
      nodeId: "hk",
      target: "172.20.0.53",
      detail: false,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("RATE_LIMITED");
      expect(result.error.status).toBe(429);
      expect(result.error.retryAfterSec).toBeGreaterThanOrEqual(20);
      expect(result.error.retryAfterSec).toBeLessThanOrEqual(26);
    }
  });

  it("returns VALIDATION_ERROR on invalid JSON response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("not-json", { status: 200 }),
    );

    const result = await queryLgRoute({
      nodeId: "hk",
      target: "172.20.0.53",
      detail: false,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
    }
  });
});

describe("fetchFreshNetworkStatus", () => {
  it("requests /api/v1/status?refresh=1 with no-store cache", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(createSampleStatusPayload()), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const status = await fetchFreshNetworkStatus();
    expect(status.summary.onlineNodes).toBe(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/v1/status?refresh=1",
      expect.objectContaining({
        cache: "no-store",
        headers: { Accept: "application/json" },
      }),
    );
  });

  it("throws ApiClientError including retryAfterSec on 429", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: "RATE_LIMITED", message: "Slow down" },
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "3",
          },
        },
      ),
    );

    await expect(fetchFreshNetworkStatus()).rejects.toEqual({
      code: "RATE_LIMITED",
      message: "Slow down",
      status: 429,
      retryAfterSec: 3,
    });
  });
});

describe("streamLgCommand", () => {
  it("dispatches meta, line, progress, mtr, and done events across chunked SSE frames", async () => {
    const chunks = [
      ": keepalive\n\n",
      'event: meta\ndata: {"nodeId":"hk","tool":"mtr","target":"wiki.dn42","resolvedIp":"172.20.0.53","family":"ipv4","startedAt":"2026-04-01T12:00:00Z"}\n\n',
      'event: line\ndata: {"seq":1,"text":"resolving target"}\r\n\r\n',
      'event: progress\ndata: {"phase":"trace","step":2,"totalSteps":4,"detail":"tracing","elapsedMs":120,',
      '"timeLimitMs":15000}\n\n',
      'event: mtr\ndata: {"nodeId":"hk","target":"wiki.dn42","resolvedIp":"172.20.0.53","family":"ipv4","protocol":"icmp","startedAt":"2026-04-01T12:00:00Z","durationMs":450,"rounds":3,"reached":true,"hops":[]}\n\n',
      'event: done\ndata: {"exitCode":0,"durationMs":455}\n\n',
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue(createSseResponse(chunks));

    const metas: LgStreamMeta[] = [];
    const lines: LgStreamLine[] = [];
    const progresses: LgStreamProgress[] = [];
    const mtrs: LgStreamMtr[] = [];
    const dones: LgStreamDone[] = [];
    const errors: ApiClientError[] = [];

    const controller = new AbortController();
    await streamLgCommand({
      nodeId: "hk",
      tool: "mtr",
      target: "wiki.dn42",
      signal: controller.signal,
      handlers: {
        onMeta: (m) => metas.push(m),
        onLine: (l) => lines.push(l),
        onProgress: (p) => progresses.push(p),
        onMtr: (m) => mtrs.push(m),
        onDone: (d) => dones.push(d),
        onError: (e) => errors.push(e),
      },
    });

    expect(metas).toHaveLength(1);
    expect(lines).toEqual([{ seq: 1, text: "resolving target" }]);
    expect(progresses).toHaveLength(1);
    expect(progresses[0]?.phase).toBe("trace");
    expect(mtrs).toHaveLength(1);
    expect(mtrs[0]?.reached).toBe(true);
    expect(dones).toEqual([{ exitCode: 0, durationMs: 455 }]);
    expect(errors).toEqual([]);
  });

  it("reports NETWORK_ERROR when stream hits premature EOF without done or error event", async () => {
    const chunks = [
      'event: meta\ndata: {"nodeId":"hk","tool":"ping","target":"172.20.0.53","resolvedIp":"172.20.0.53","family":"ipv4","startedAt":"2026-04-01T12:00:00Z"}\n\n',
      'event: line\ndata: {"seq":1,"text":"64 bytes from 172.20.0.53"}\n\n',
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue(createSseResponse(chunks));

    const dones: LgStreamDone[] = [];
    const errors: ApiClientError[] = [];
    const controller = new AbortController();

    await streamLgCommand({
      nodeId: "hk",
      tool: "ping",
      target: "172.20.0.53",
      signal: controller.signal,
      handlers: {
        onMeta: () => {},
        onLine: () => {},
        onDone: (d) => dones.push(d),
        onError: (e) => errors.push(e),
      },
    });

    expect(dones).toEqual([]);
    expect(errors).toEqual([
      {
        code: "NETWORK_ERROR",
        message: "Stream closed unexpectedly",
      },
    ]);
  });

  it("does not report onError or onDone when stream is aborted by caller", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode(
            'event: line\ndata: {"seq":1,"text":"partial line"}\n\n',
          ),
        );
        controller.abort();
        streamController.close();
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const dones: LgStreamDone[] = [];
    const errors: ApiClientError[] = [];

    await streamLgCommand({
      nodeId: "hk",
      tool: "ping",
      target: "172.20.0.53",
      signal: controller.signal,
      handlers: {
        onMeta: () => {},
        onLine: () => {},
        onDone: (d) => dones.push(d),
        onError: (e) => errors.push(e),
      },
    });

    expect(dones).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("dispatches SSE error event without triggering unexpected EOF error", async () => {
    const chunks = [
      'event: error\ndata: {"code":"NODE_OFFLINE","message":"Agent disconnected"}\n\n',
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue(createSseResponse(chunks));

    const dones: LgStreamDone[] = [];
    const errors: ApiClientError[] = [];
    const controller = new AbortController();

    await streamLgCommand({
      nodeId: "hk",
      tool: "ping",
      target: "172.20.0.53",
      signal: controller.signal,
      handlers: {
        onMeta: () => {},
        onLine: () => {},
        onDone: (d) => dones.push(d),
        onError: (e) => errors.push(e),
      },
    });

    expect(dones).toEqual([]);
    expect(errors).toEqual([
      {
        code: "NODE_OFFLINE",
        message: "Agent disconnected",
      },
    ]);
  });

  it("propagates 429 Retry-After header when SSE endpoint rate-limits request", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: "RATE_LIMITED", message: "Too many stream requests" },
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "9",
          },
        },
      ),
    );

    const errors: ApiClientError[] = [];
    const controller = new AbortController();

    await streamLgCommand({
      nodeId: "hk",
      tool: "ping",
      target: "172.20.0.53",
      signal: controller.signal,
      handlers: {
        onMeta: () => {},
        onLine: () => {},
        onDone: () => {},
        onError: (e) => errors.push(e),
      },
    });

    expect(errors).toEqual([
      {
        code: "RATE_LIMITED",
        message: "Too many stream requests",
        status: 429,
        retryAfterSec: 9,
      },
    ]);
  });
});
