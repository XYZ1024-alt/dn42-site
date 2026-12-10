import useSWR from "swr";
import { z } from "zod";
import {
  apiErrorDetailSchema,
  apiErrorResponseSchema,
  infoResponseSchema,
  lgRouteRequestSchema,
  lgRouteResponseSchema,
  lgStreamDoneSchema,
  lgStreamLineSchema,
  lgStreamMetaSchema,
  lgStreamMtrSchema,
  lgStreamProgressSchema,
  statusResponseSchema,
  type ApiErrorCode,
  type ApiErrorDetail,
  type InfoResponse,
  type LgRouteRequest,
  type LgRouteResponse,
  type LgStreamDone,
  type LgStreamLine,
  type LgStreamMeta,
  type LgStreamMtr,
  type LgStreamProgress,
  type LgStreamTool,
  type StatusResponse,
} from "./schemas";

export interface ApiClientError {
  readonly code: ApiErrorCode | "NETWORK_ERROR" | "VALIDATION_ERROR";
  readonly message: string;
  readonly status?: number;
  readonly retryAfterSec?: number;
}

export type ApiResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ApiClientError };

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { readonly [key: string]: JsonValue };

function parseJsonSafe(rawText: string): { ok: true; value: JsonValue } | { ok: false } {
  try {
    const value: JsonValue = JSON.parse(rawText);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function parseRetryAfterSec(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
  }
  const targetMs = Date.parse(trimmed);
  if (!Number.isNaN(targetMs)) {
    const diffSec = Math.ceil((targetMs - Date.now()) / 1000);
    return diffSec > 0 ? diffSec : undefined;
  }
  return undefined;
}

function parseHttpError(
  status: number,
  rawText: string,
  headers?: Headers,
): ApiClientError {
  const retryAfterSec =
    status === 429
      ? parseRetryAfterSec(headers?.get("Retry-After") ?? null)
      : undefined;
  const retryField = retryAfterSec !== undefined ? { retryAfterSec } : {};

  const json = parseJsonSafe(rawText);
  if (json.ok) {
    const parsed = apiErrorResponseSchema.safeParse(json.value);
    if (parsed.success) {
      return {
        code: parsed.data.error.code,
        message: parsed.data.error.message,
        status,
        ...retryField,
      };
    }
  }
  const fallbackMessage = rawText.trim() || `HTTP ${status}`;
  return {
    code: status === 429 ? "RATE_LIMITED" : status === 503 ? "NODE_OFFLINE" : "UPSTREAM_ERROR",
    message: fallbackMessage,
    status,
    ...retryField,
  };
}

function parseSchemaResponse<T>(
  schema: z.ZodType<T>,
  rawText: string,
  endpoint: string,
): ApiResult<T> {
  const json = parseJsonSafe(rawText);
  if (!json.ok) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: `Invalid JSON response from ${endpoint}`,
      },
    };
  }
  const parsed = schema.safeParse(json.value);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: `Unexpected payload schema from ${endpoint}: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      },
    };
  }
  return { ok: true, data: parsed.data };
}

function toNetworkError(cause: Error | string): ApiClientError {
  const message = cause instanceof Error ? cause.message : cause;
  return {
    code: "NETWORK_ERROR",
    message: message || "Network request failed",
  };
}

async function requestJson<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (cause) {
    return {
      ok: false,
      error: toNetworkError(cause instanceof Error ? cause : String(cause)),
    };
  }

  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (cause) {
    return {
      ok: false,
      error: toNetworkError(cause instanceof Error ? cause : String(cause)),
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      error: parseHttpError(response.status, bodyText, response.headers),
    };
  }

  return parseSchemaResponse(schema, bodyText, url);
}

async function fetchOrThrow<T>(
  url: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const result = await requestJson(url, schema, {
    ...init,
    headers: {
      Accept: "application/json",
      ...init?.headers,
    },
  });
  if (!result.ok) {
    throw result.error;
  }
  return result.data;
}

export function useNetworkInfo() {
  return useSWR<InfoResponse, ApiClientError>(
    "/api/v1/info",
    (url: string) => fetchOrThrow(url, infoResponseSchema),
    {
      revalidateOnFocus: false,
      dedupingInterval: 60_000,
    },
  );
}

export function useNetworkStatus() {
  return useSWR<StatusResponse, ApiClientError>(
    "/api/v1/status",
    (url: string) => fetchOrThrow(url, statusResponseSchema),
    {
      refreshInterval: 15_000,
      revalidateOnFocus: true,
      dedupingInterval: 5_000,
    },
  );
}

export function fetchFreshNetworkStatus(): Promise<StatusResponse> {
  return fetchOrThrow("/api/v1/status?refresh=1", statusResponseSchema, {
    cache: "no-store",
  });
}

export async function queryLgRoute(
  payload: LgRouteRequest,
  signal?: AbortSignal,
): Promise<ApiResult<LgRouteResponse>> {
  const validatedReq = lgRouteRequestSchema.safeParse(payload);
  if (!validatedReq.success) {
    return {
      ok: false,
      error: {
        code: "INVALID_TARGET",
        message: validatedReq.error.issues[0]?.message ?? "Invalid target",
      },
    };
  }

  return requestJson("/api/v1/lg/route", lgRouteResponseSchema, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(validatedReq.data),
    signal,
  });
}

export interface LgStreamHandlers {
  readonly onMeta: (meta: LgStreamMeta) => void;
  readonly onLine: (line: LgStreamLine) => void;
  readonly onProgress?: (progress: LgStreamProgress) => void;
  readonly onMtr?: (mtr: LgStreamMtr) => void;
  readonly onDone: (done: LgStreamDone) => void;
  readonly onError: (error: ApiClientError) => void;
}

export interface LgStreamParams {
  readonly nodeId: string;
  readonly tool: LgStreamTool;
  readonly target: string;
  readonly signal: AbortSignal;
  readonly handlers: LgStreamHandlers;
}

function dispatchSseBlock(block: string, handlers: LgStreamHandlers): boolean {
  let eventName = "message";
  const dataLines: string[] = [];

  for (const rawLine of block.split(/\r?\n/)) {
    if (rawLine.startsWith(":") || rawLine.length === 0) {
      continue;
    }
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice("event:".length).trim();
    } else if (rawLine.startsWith("data:")) {
      dataLines.push(rawLine.slice("data:".length).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return false;
  }

  const dataStr = dataLines.join("\n");
  const json = parseJsonSafe(dataStr);
  if (!json.ok) {
    return false;
  }

  if (eventName === "meta") {
    const parsed = lgStreamMetaSchema.safeParse(json.value);
    if (parsed.success) {
      handlers.onMeta(parsed.data);
    }
    return false;
  }

  if (eventName === "line") {
    const parsed = lgStreamLineSchema.safeParse(json.value);
    if (parsed.success) {
      handlers.onLine(parsed.data);
    }
    return false;
  }

  if (eventName === "progress") {
    const parsed = lgStreamProgressSchema.safeParse(json.value);
    if (parsed.success) {
      handlers.onProgress?.(parsed.data);
    }
    return false;
  }

  if (eventName === "mtr") {
    const parsed = lgStreamMtrSchema.safeParse(json.value);
    if (parsed.success) {
      handlers.onMtr?.(parsed.data);
    } else {
      handlers.onError({
        code: "VALIDATION_ERROR",
        message: `Unexpected MTR payload: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      });
      return true;
    }
    return false;
  }

  if (eventName === "done") {
    const parsed = lgStreamDoneSchema.safeParse(json.value);
    if (parsed.success) {
      handlers.onDone(parsed.data);
    } else {
      handlers.onError({
        code: "VALIDATION_ERROR",
        message: `Unexpected done payload: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      });
    }
    return true;
  }

  if (eventName === "error") {
    const parsed = apiErrorDetailSchema.safeParse(json.value);
    const detail: ApiErrorDetail = parsed.success
      ? parsed.data
      : { code: "UPSTREAM_ERROR", message: dataStr };
    handlers.onError({
      code: detail.code,
      message: detail.message,
    });
    return true;
  }

  return false;
}

export async function streamLgCommand(params: LgStreamParams): Promise<void> {
  const { nodeId, tool, target, signal, handlers } = params;
  const search = new URLSearchParams({
    nodeId,
    tool,
    target: target.trim(),
  });

  let response: Response;
  try {
    response = await fetch(`/api/v1/lg/stream?${search.toString()}`, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
      signal,
    });
  } catch (cause) {
    if (signal.aborted) {
      return;
    }
    handlers.onError(toNetworkError(cause instanceof Error ? cause : String(cause)));
    return;
  }

  if (!response.ok) {
    let bodyText = "";
    try {
      bodyText = await response.text();
    } catch {
      // Keep empty fallback body when response stream cannot be read.
    }
    handlers.onError(parseHttpError(response.status, bodyText, response.headers));
    return;
  }

  if (!response.body) {
    handlers.onError({
      code: "UPSTREAM_ERROR",
      message: "Empty stream body",
    });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const block of parts) {
        if (terminated) {
          break;
        }
        if (block.trim().length > 0) {
          if (dispatchSseBlock(block, handlers)) {
            terminated = true;
          }
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0 && !terminated) {
      if (dispatchSseBlock(buffer, handlers)) {
        terminated = true;
      }
    }
  } catch (cause) {
    if (signal.aborted) {
      return;
    }
    handlers.onError(toNetworkError(cause instanceof Error ? cause : String(cause)));
    return;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Lock already released.
    }
  }

  if (!terminated && !signal.aborted) {
    handlers.onError({
      code: "NETWORK_ERROR",
      message: "Stream closed unexpectedly",
    });
  }
}
