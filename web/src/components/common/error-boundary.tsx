import type { ReactNode } from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import {
  ErrorBoundary,
  getErrorMessage,
  type FallbackProps,
} from "react-error-boundary";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useLocale } from "@/context/use-locale";

type ResetKey = string | number | boolean | null | undefined;

interface AppErrorBoundaryProps {
  readonly children: ReactNode;
  readonly resetKeys?: ResetKey[];
}

const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading (?:css )?chunk/i,
  /unable to preload css/i,
];

function isChunkLoadFailure(error: FallbackProps["error"]): boolean {
  if (error instanceof Error && error.name === "ChunkLoadError") {
    return true;
  }
  const message = getErrorMessage(error);
  if (!message) {
    return false;
  }
  return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

function ErrorFallback({ error, resetErrorBoundary }: FallbackProps) {
  const { messages } = useLocale();
  const chunkFailure = isChunkLoadFailure(error);
  const errorDetail = chunkFailure ? undefined : getErrorMessage(error);

  const handleReload = () => {
    window.location.reload();
  };

  return (
    <section
      role="alert"
      className="mx-auto max-w-2xl px-4 py-12 sm:px-6 sm:py-16"
    >
      <Card className="border-rose-500/30 shadow-2xs">
        <CardContent className="space-y-4 p-6">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-md border border-rose-500/30 bg-rose-500/10 p-2 text-rose-700 dark:text-rose-300">
              <AlertTriangle className="size-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="text-base font-semibold tracking-tight text-foreground">
                {chunkFailure
                  ? messages.errorBoundary.chunkTitle
                  : messages.errorBoundary.title}
              </h2>
              <p className="text-sm text-muted-foreground">
                {chunkFailure
                  ? messages.errorBoundary.chunkDescription
                  : messages.errorBoundary.description}
              </p>
            </div>
          </div>

          {errorDetail ? (
            <p className="rounded-md border border-border bg-muted/50 px-3 py-2 font-mono text-xs break-words text-muted-foreground">
              {errorDetail}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {chunkFailure ? (
              <>
                <Button type="button" size="sm" onClick={handleReload}>
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  <span>{messages.errorBoundary.reloadPage}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => resetErrorBoundary()}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span>{messages.common.retry}</span>
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => resetErrorBoundary()}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  <span>{messages.common.retry}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleReload}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  <span>{messages.errorBoundary.reloadPage}</span>
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

export function AppErrorBoundary({
  children,
  resetKeys,
}: AppErrorBoundaryProps) {
  return (
    <ErrorBoundary FallbackComponent={ErrorFallback} resetKeys={resetKeys}>
      {children}
    </ErrorBoundary>
  );
}
